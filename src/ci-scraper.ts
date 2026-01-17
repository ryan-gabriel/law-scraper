/**
 * CI/CD Mass Scraper for Indonesian Laws
 * 
 * Headless scraper designed for GitHub Actions automation.
 * Processes one batch (400 files by default), then exits cleanly.
 * 
 * @module ci-scraper
 */

import axios from 'axios';
import * as cheerio from 'cheerio';
import * as fs from 'fs';
import * as path from 'path';
import dotenv from 'dotenv';
import { RegulationInfo } from './types';
import { downloadBatch } from './downloader';
import { extractBatch } from './extractor';
import { chunkBatch } from './chunker';
import { ingestChunks } from './ingestor';

dotenv.config();

const BASE_URL = 'https://peraturan.go.id';
const SEARCH_URL = `${BASE_URL}/cari`;
const BATCH_SIZE = parseInt(process.env.BATCH_SIZE || '400', 10);
const PINECONE_DELAY_MS = parseInt(process.env.PINECONE_DELAY_MS || '60000', 10);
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
        let count = 0;
        for (const file of files) {
            if (file.endsWith('.pdf')) {
                fs.unlinkSync(path.join(PDF_DIR, file));
                count++;
            }
        }
        console.log(`🗑️  Cleaned up ${count} PDFs`);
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

    $('div.strip.grid').each((_, element) => {
        const $item = $(element);
        const $detailLink = $item.find('a[title="lihat detail"]');
        if (!$detailLink.length) return;

        const href = $detailLink.attr('href');
        if (!href || !href.includes('/id/')) return;

        const slug = href.replace('/id/', '').toLowerCase();
        if (seen.has(slug)) return;
        seen.add(slug);

        const title = $detailLink.text().trim();
        if (!title || title.length < 3) return;

        const $pdfLink = $item.find('a[href*="/files/"]');
        if (!$pdfLink.length) return;

        let pdfHref = $pdfLink.attr('href') || '';
        const pdfUrl = pdfHref.startsWith('http') ? pdfHref : `${BASE_URL}${pdfHref}`;

        const $wrapper = $item.find('.wrapper');
        const fullTitle = $wrapper.find('p').first().text().trim();

        const typeLabel = $item.find('a.float-right').text().trim().toLowerCase();
        let type: any = 'other';
        if (typeLabel === 'uu' || slug.includes('uu-no')) type = 'uu';
        else if (typeLabel === 'perppu' || slug.includes('perppu')) type = 'perppu';
        else if (typeLabel === 'pp' || slug.includes('pp-no')) type = 'pp';
        else if (typeLabel === 'perpres' || slug.includes('perpres')) type = 'perpres';
        else if (typeLabel === 'permen' || slug.includes('permen')) type = 'permen';
        else if (typeLabel === 'perban' || slug.includes('peraturan-')) type = 'perban';
        else if (typeLabel === 'perda' || slug.includes('perda')) type = 'perda';

        let year = 2024;
        const $yearLink = $item.find('a.wish_bt');
        if ($yearLink.length) {
            const yearNum = parseInt($yearLink.text().trim(), 10);
            if (yearNum > 1900 && yearNum < 2100) year = yearNum;
        }
        if (year === 2024) {
            const yearMatch = fullTitle.match(/Tahun\s+(\d{4})/i) || slug.match(/tahun-(\d{4})/);
            if (yearMatch) year = parseInt(yearMatch[1], 10);
        }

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
 * Fetches a search page with retry logic
 */
async function fetchSearchPage(page: number, retries = 3): Promise<string> {
    const url = `${SEARCH_URL}?PeraturanSearch%5Btentang%5D=&PeraturanSearch%5Bnomor%5D=&PeraturanSearch%5Btahun%5D=&PeraturanSearch%5Bjenis_peraturan_id%5D=&PeraturanSearch%5Bpemrakarsa_id%5D=&PeraturanSearch%5Bstatus%5D=Berlaku&page=${page}`;

    for (let attempt = 1; attempt <= retries; attempt++) {
        try {
            const response = await axios.get(url, {
                headers: {
                    'User-Agent': 'LexiPulse Legal Document Crawler (Educational Purpose)',
                    'Accept': 'text/html',
                },
                timeout: 30000,
            });
            return response.data;
        } catch (error) {
            console.log(`   ⚠️  Page ${page} fetch attempt ${attempt} failed, retrying...`);
            if (attempt === retries) throw error;
            await new Promise(r => setTimeout(r, 5000 * attempt));
        }
    }
    throw new Error(`Failed to fetch page ${page}`);
}

/**
 * Crawls pages to collect regulations
 */
async function crawlBatch(
    startPage: number,
    targetCount: number,
    maxPages: number = 100
): Promise<{ regulations: RegulationInfo[]; lastPage: number; hasMore: boolean }> {
    const regulations: RegulationInfo[] = [];
    let currentPage = startPage;
    const seenIds = new Set<string>();
    const delay = parseInt(process.env.SCRAPE_DELAY_MS || '2000', 10);

    console.log(`\n📋 Crawling from page ${startPage} to collect ${targetCount} regulations...`);

    while (regulations.length < targetCount && currentPage < startPage + maxPages) {
        try {
            const html = await fetchSearchPage(currentPage);
            const pageRegs = parseSearchPage(html);

            let added = 0;
            for (const reg of pageRegs) {
                if (!seenIds.has(reg.id) && regulations.length < targetCount) {
                    seenIds.add(reg.id);
                    regulations.push(reg);
                    added++;
                }
            }

            console.log(`   Page ${currentPage}: Found ${pageRegs.length} regulations (Added: ${added}, Total: ${regulations.length})`);

            if (pageRegs.length === 0) {
                console.log(`   📭 Empty page, stopping crawl`);
                break;
            }

            currentPage++;
            await new Promise(r => setTimeout(r, delay));
        } catch (error) {
            console.error(`   ❌ Error on page ${currentPage}:`, error instanceof Error ? error.message : error);
            break;
        }
    }

    return {
        regulations,
        lastPage: currentPage,
        hasMore: regulations.length >= targetCount,
    };
}

/**
 * Processes a batch of regulations with rate-limited ingestion
 */
async function processBatch(regulations: RegulationInfo[], batchNum: number): Promise<number> {
    console.log(`\n${'═'.repeat(60)}`);
    console.log(`📦 BATCH ${batchNum}: Processing ${regulations.length} regulations`);
    console.log(`${'═'.repeat(60)}`);

    // Step 1: Download PDFs
    console.log(`\n📥 Step 1: Downloading PDFs...`);
    const downloadResults = await downloadBatch(regulations, {
        outputDir: PDF_DIR,
        concurrency: 3,
        delayMs: 1500,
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

    // Step 4: Ingest to Pinecone with rate limiting
    console.log(`\n🔗 Step 4: Ingesting to Pinecone (with ${PINECONE_DELAY_MS}ms delay between batches)...`);
    const ingested = await ingestChunks(chunks, {
        namespace: 'indonesian-laws',
        batchSize: 50,
        delayMs: PINECONE_DELAY_MS,
    });

    console.log(`\n✅ Batch ${batchNum} complete: ${ingested} chunks ingested`);
    return ingested;
}

/**
 * Main CI scraping function - processes ONE batch then exits
 */
async function ciScrape(): Promise<void> {
    console.log('\n' + '═'.repeat(60));
    console.log('🤖 LEXIPULSE CI SCRAPER');
    console.log(`   Batch size: ${BATCH_SIZE} documents`);
    console.log(`   Pinecone delay: ${PINECONE_DELAY_MS}ms`);
    console.log('   Mode: Single batch (CI/CD)');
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

    const batchNum = Math.floor(progress.totalProcessed / BATCH_SIZE) + 1;

    try {
        // Clean up any leftover PDFs from previous runs
        cleanupPdfs();

        // Crawl for batch
        const crawlResult = await crawlBatch(progress.lastPage, BATCH_SIZE, 100);

        if (crawlResult.regulations.length === 0) {
            console.log('\n🎉 No more regulations to process! Scraping complete.');
            process.exit(0);
        }

        // Process the batch
        const ingested = await processBatch(crawlResult.regulations, batchNum);

        // Update progress
        progress.lastPage = crawlResult.lastPage;
        progress.totalProcessed += crawlResult.regulations.length;
        progress.totalIngested += ingested;
        progress.lastUpdated = new Date().toISOString();
        saveProgress(progress);

        // Clean up PDFs
        cleanupPdfs();

        // Summary
        console.log('\n' + '═'.repeat(60));
        console.log('✅ BATCH COMPLETE');
        console.log('═'.repeat(60));
        console.log(`   Batch number: ${batchNum}`);
        console.log(`   Regulations processed: ${crawlResult.regulations.length}`);
        console.log(`   Chunks ingested: ${ingested}`);
        console.log(`   Total processed: ${progress.totalProcessed}`);
        console.log(`   Total ingested: ${progress.totalIngested}`);
        console.log(`   More to process: ${crawlResult.hasMore}`);

        if (!crawlResult.hasMore) {
            console.log('\n🎉 ALL REGULATIONS PROCESSED!');
        }

        process.exit(0);
    } catch (error) {
        console.error('\n❌ Batch error:', error instanceof Error ? error.message : error);
        console.log('   Progress saved. Will retry on next run.');
        saveProgress(progress);
        process.exit(1);
    }
}

// Run
ciScrape().catch(err => {
    console.error('Fatal error:', err);
    process.exit(1);
});
