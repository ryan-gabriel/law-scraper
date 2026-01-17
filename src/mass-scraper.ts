/**
 * Interactive Mass Scraper for Indonesian Laws with status=Berlaku
 * 
 * This script scrapes active regulations from peraturan.go.id
 * in batches of 200, ingests to Pinecone, then asks before continuing.
 * 
 * @module mass-scraper
 */

import axios from 'axios';
import * as cheerio from 'cheerio';
import * as fs from 'fs';
import * as path from 'path';
import * as readline from 'readline';
import dotenv from 'dotenv';
import { RegulationInfo } from './types';
import { downloadBatch } from './downloader';
import { extractBatch } from './extractor';
import { chunkBatch } from './chunker';
import { ingestChunks } from './ingestor';

dotenv.config();

const BASE_URL = 'https://peraturan.go.id';
const SEARCH_URL = `${BASE_URL}/cari`;
const BATCH_SIZE = 200; // Batch size for automated processing
const DATA_DIR = path.join(__dirname, '..', 'data');
const PDF_DIR = path.join(DATA_DIR, 'pdfs');
const PROGRESS_FILE = path.join(DATA_DIR, 'progress.json');

interface Progress {
    lastPage: number;
    totalProcessed: number;
    totalIngested: number;
    startedAt: string;
    lastUpdated: string;
}

/**
 * Prompts user for input
 */
function askUser(question: string): Promise<string> {
    const rl = readline.createInterface({
        input: process.stdin,
        output: process.stdout,
    });

    return new Promise((resolve) => {
        rl.question(question, (answer) => {
            rl.close();
            resolve(answer.trim().toLowerCase());
        });
    });
}

/**
 * Saves progress to file for resume capability
 */
function saveProgress(progress: Progress): void {
    fs.writeFileSync(PROGRESS_FILE, JSON.stringify(progress, null, 2));
}

/**
 * Loads progress from file
 */
function loadProgress(): Progress | null {
    if (fs.existsSync(PROGRESS_FILE)) {
        return JSON.parse(fs.readFileSync(PROGRESS_FILE, 'utf-8'));
    }
    return null;
}

/**
 * Cleans up all PDFs in the directory
 */
function cleanupPdfs(): void {
    if (fs.existsSync(PDF_DIR)) {
        const files = fs.readdirSync(PDF_DIR);
        for (const file of files) {
            if (file.endsWith('.pdf')) {
                fs.unlinkSync(path.join(PDF_DIR, file));
            }
        }
        console.log(`   🗑️  Cleaned up ${files.length} PDFs`);
    }
}

/**
 * Ensures directories exist
 */
function ensureDirectories(): void {
    [DATA_DIR, PDF_DIR].forEach(dir => {
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
    });
}

/**
 * Parses regulation info from a search result page
 */
function parseSearchPage(html: string): RegulationInfo[] {
    const $ = cheerio.load(html);
    const regulations: RegulationInfo[] = [];
    const seen = new Set<string>();

    // Each regulation is in div.strip.grid inside div.col-md-12
    $('div.strip.grid').each((_, element) => {
        const $item = $(element);

        // Find the detail link with title="lihat detail"
        const $detailLink = $item.find('a[title="lihat detail"]');
        if (!$detailLink.length) return;

        const href = $detailLink.attr('href');
        if (!href || !href.includes('/id/')) return;

        // Extract slug from URL
        const slug = href.replace('/id/', '').toLowerCase();
        if (seen.has(slug)) return;
        seen.add(slug);

        const title = $detailLink.text().trim();
        if (!title || title.length < 3) return;

        // Find PDF link
        const $pdfLink = $item.find('a[href*="/files/"]');
        if (!$pdfLink.length) return;

        let pdfHref = $pdfLink.attr('href') || '';
        const pdfUrl = pdfHref.startsWith('http') ? pdfHref : `${BASE_URL}${pdfHref}`;

        // Extract regulation number text (e.g., "Undang-Undang Nomor 1 Tahun 2026")
        const $wrapper = $item.find('.wrapper');
        const fullTitle = $wrapper.find('p').first().text().trim();

        // Extract type from type label or slug
        const typeLabel = $item.find('a.float-right').text().trim().toLowerCase();
        let type: any = 'other';
        if (typeLabel === 'uu' || slug.includes('uu-no') || slug.startsWith('uu-')) type = 'uu';
        else if (typeLabel === 'perppu' || slug.includes('perppu')) type = 'perppu';
        else if (typeLabel === 'pp' || slug.includes('pp-no') || slug.startsWith('pp-')) type = 'pp';
        else if (typeLabel === 'perpres' || slug.includes('perpres')) type = 'perpres';
        else if (typeLabel === 'permen' || slug.includes('permen')) type = 'permen';
        else if (typeLabel === 'perban' || slug.includes('perban') || slug.includes('peraturan-')) type = 'perban';
        else if (typeLabel === 'perda' || slug.includes('perda')) type = 'perda';

        // Extract year from year link or title
        let year = 2024;
        const $yearLink = $item.find('a.wish_bt');
        if ($yearLink.length) {
            const yearText = $yearLink.text().trim();
            const yearNum = parseInt(yearText, 10);
            if (yearNum > 1900 && yearNum < 2100) year = yearNum;
        }
        if (year === 2024) {
            const yearMatch = fullTitle.match(/Tahun\s+(\d{4})/i) || slug.match(/tahun-(\d{4})/);
            if (yearMatch) year = parseInt(yearMatch[1], 10);
        }

        // Extract number
        let number = 0;
        const numberMatch = fullTitle.match(/Nomor\s+(\d+)/i) || slug.match(/-no-(\d+)/);
        if (numberMatch) number = parseInt(numberMatch[1], 10);

        regulations.push({
            id: slug,
            title: fullTitle ? `${fullTitle} - ${title}` : title,
            type,
            year,
            number,
            detailUrl: `${BASE_URL}/id/${slug}`,
            pdfUrl,
            slug,
        });
    });

    return regulations;
}

/**
 * Fetches a search page
 */
async function fetchSearchPage(page: number): Promise<string> {
    const url = `${SEARCH_URL}?PeraturanSearch%5Btentang%5D=&PeraturanSearch%5Bnomor%5D=&PeraturanSearch%5Btahun%5D=&PeraturanSearch%5Bjenis_peraturan_id%5D=&PeraturanSearch%5Bpemrakarsa_id%5D=&PeraturanSearch%5Bstatus%5D=Berlaku&page=${page}`;

    const response = await axios.get(url, {
        headers: {
            'User-Agent': 'LexiPulse Legal Document Crawler (Educational Purpose)',
            'Accept': 'text/html',
        },
        timeout: 30000,
    });

    return response.data;
}

/**
 * Crawls multiple pages to collect batch of regulations
 */
async function crawlBatch(startPage: number, targetCount: number, delayMs: number = 1000): Promise<{ regulations: RegulationInfo[]; lastPage: number; hasMore: boolean }> {
    const regulations: RegulationInfo[] = [];
    let currentPage = startPage;
    let hasMore = true;
    let consecutiveEmptyPages = 0;

    console.log(`\n📋 Crawling from page ${startPage} to collect ${targetCount} regulations...`);

    while (regulations.length < targetCount) {
        try {
            const html = await fetchSearchPage(currentPage);
            const pageRegulations = parseSearchPage(html);

            if (pageRegulations.length === 0) {
                consecutiveEmptyPages++;
                console.log(`   Page ${currentPage}: No regulations found (empty page ${consecutiveEmptyPages})`);

                if (consecutiveEmptyPages >= 3) {
                    console.log(`   Reached ${consecutiveEmptyPages} consecutive empty pages, assuming end of results`);
                    hasMore = false;
                    break;
                }

                currentPage++;
                await new Promise(resolve => setTimeout(resolve, delayMs));
                continue;
            }

            consecutiveEmptyPages = 0;
            regulations.push(...pageRegulations);
            console.log(`   Page ${currentPage}: Found ${pageRegulations.length} regulations (Total: ${regulations.length})`);

            currentPage++;
            await new Promise(resolve => setTimeout(resolve, delayMs));
        } catch (error) {
            console.error(`   ❌ Error on page ${currentPage}:`, error instanceof Error ? error.message : error);
            currentPage++;
            consecutiveEmptyPages++;

            if (consecutiveEmptyPages >= 5) {
                console.log(`   Too many errors, stopping crawl`);
                hasMore = false;
                break;
            }
        }
    }

    if (regulations.length < targetCount) {
        hasMore = false;
    }

    return {
        regulations: regulations.slice(0, targetCount),
        lastPage: currentPage,
        hasMore,
    };
}

/**
 * Processes a batch of regulations: download, extract, chunk, ingest
 */
async function processBatch(regulations: RegulationInfo[], batchNum: number): Promise<number> {
    console.log(`\n${'═'.repeat(60)}`);
    console.log(`📦 BATCH ${batchNum}: Processing ${regulations.length} regulations`);
    console.log(`${'═'.repeat(60)}`);

    // Step 1: Download PDFs
    console.log(`\n📥 Step 1: Downloading PDFs...`);
    const downloadResults = await downloadBatch(regulations, {
        outputDir: PDF_DIR,
        delayMs: 1500,
        concurrency: 3,
    });

    const successfulDownloads = downloadResults.filter(r => r.success);
    console.log(`   Downloaded: ${successfulDownloads.length}/${regulations.length}`);

    if (successfulDownloads.length === 0) {
        console.log(`   ⚠️  No PDFs downloaded, skipping batch`);
        return 0;
    }

    // Step 2: Extract text
    console.log(`\n📄 Step 2: Extracting text...`);
    const extractItems = successfulDownloads.map(r => ({
        path: r.localPath,
        regulation: r.regulation,
    }));
    const documents = await extractBatch(extractItems);
    console.log(`   Extracted: ${documents.length}/${successfulDownloads.length}`);

    if (documents.length === 0) {
        console.log(`   ⚠️  No text extracted, skipping batch`);
        return 0;
    }

    // Step 3: Chunk documents
    console.log(`\n✂️  Step 3: Chunking documents...`);
    const chunks = chunkBatch(documents, { chunkSize: 1024, overlap: 128 });
    console.log(`   Created: ${chunks.length} chunks`);

    // Step 4: Ingest to Pinecone
    console.log(`\n🔗 Step 4: Ingesting to Pinecone...`);
    const ingested = await ingestChunks(chunks, {
        namespace: 'indonesian-laws',
        batchSize: 50,
    });

    console.log(`\n✅ Batch ${batchNum} complete: ${ingested} chunks ingested`);
    return ingested;
}

/**
 * Main interactive mass scraping function
 */
async function massScrape(): Promise<void> {
    console.log('\n' + '═'.repeat(60));
    console.log('🚀 LEXIPULSE INTERACTIVE SCRAPER');
    console.log('   Batch size: 200 documents');
    console.log('   Will ask before each batch');
    console.log('═'.repeat(60));

    ensureDirectories();

    // Load or initialize progress
    let progress = loadProgress();
    if (progress) {
        console.log(`\n📂 Resuming from previous run:`);
        console.log(`   Last page: ${progress.lastPage}`);
        console.log(`   Total processed: ${progress.totalProcessed}`);
        console.log(`   Total ingested: ${progress.totalIngested}`);
    } else {
        progress = {
            lastPage: 1,
            totalProcessed: 0,
            totalIngested: 0,
            startedAt: new Date().toISOString(),
            lastUpdated: new Date().toISOString(),
        };
        console.log(`\n📂 Starting fresh scrape`);
    }

    let batchNum = Math.floor(progress.totalProcessed / BATCH_SIZE) + 1;
    let hasMore = true;
    let shouldContinue = true;

    while (hasMore && shouldContinue) {
        try {
            // Crawl for next batch
            const crawlResult = await crawlBatch(progress.lastPage, BATCH_SIZE, 800);

            if (crawlResult.regulations.length === 0) {
                console.log('\n🎉 No more regulations to process!');
                break;
            }

            // Process the batch
            const ingested = await processBatch(crawlResult.regulations, batchNum);

            // Update progress
            progress.lastPage = crawlResult.lastPage;
            progress.totalProcessed += crawlResult.regulations.length;
            progress.totalIngested += ingested;
            progress.lastUpdated = new Date().toISOString();
            saveProgress(progress);

            hasMore = crawlResult.hasMore;
            batchNum++;

            console.log(`\n${'═'.repeat(60)}`);
            console.log(`📊 PROGRESS UPDATE:`);
            console.log(`   Pages crawled up to: ${progress.lastPage}`);
            console.log(`   Total processed: ${progress.totalProcessed}`);
            console.log(`   Total ingested: ${progress.totalIngested}`);
            console.log(`   More to process: ${hasMore}`);
            console.log(`${'═'.repeat(60)}`);

            if (hasMore) {
                // Ask user before continuing
                console.log(`\n🛑 Batch complete!`);
                console.log(`   PDFs are still in: ${PDF_DIR}`);
                console.log(`   Progress saved to: ${PROGRESS_FILE}`);

                const answer = await askUser('\n👉 Continue to next batch? (y/n): ');

                if (answer === 'y' || answer === 'yes') {
                    // Clean up PDFs before next batch
                    console.log(`\n🗑️  Cleaning up PDFs before next batch...`);
                    cleanupPdfs();
                    shouldContinue = true;
                } else {
                    console.log(`\n📁 Keeping PDFs for resume tomorrow.`);
                    console.log(`   To resume, just run: npm run mass-scrape`);
                    shouldContinue = false;
                }
            }
        } catch (error) {
            console.error('\n❌ Batch error:', error instanceof Error ? error.message : error);
            console.log('   Progress saved. You can resume later.');
            saveProgress(progress);
            break;
        }
    }

    console.log('\n' + '═'.repeat(60));
    if (shouldContinue && !hasMore) {
        console.log('🎉 MASS SCRAPING COMPLETE!');
    } else {
        console.log('⏸️  SCRAPING PAUSED');
        console.log('   Run npm run mass-scrape to continue');
    }
    console.log('═'.repeat(60));
    console.log(`   Total pages crawled: ${progress.lastPage}`);
    console.log(`   Total regulations processed: ${progress.totalProcessed}`);
    console.log(`   Total chunks ingested: ${progress.totalIngested}`);
    console.log(`   Started: ${progress.startedAt}`);
    console.log(`   Last updated: ${new Date().toISOString()}`);
}

// Run if called directly
massScrape().catch(console.error);
