/**
 * Indonesian Law Scraper - CLI Entry Point
 * 
 * Main entry point for the scraper CLI. Provides commands for crawling,
 * downloading, extracting, and ingesting Indonesian law PDFs for RAG.
 * 
 * @module index
 */

import { Command } from 'commander';
import * as path from 'path';
import * as fs from 'fs';
import dotenv from 'dotenv';
import { RegulationType, RegulationInfo } from './types';
import { crawlRegulationType, crawlMultipleTypes } from './crawler';
import { downloadBatch, filterAlreadyDownloaded } from './downloader';
import { extractBatch } from './extractor';
import { chunkBatch } from './chunker';
import { ingestChunks, searchChunks, getIndexStats } from './ingestor';

// Load environment variables
dotenv.config();

const program = new Command();
const DATA_DIR = path.join(__dirname, '..', 'data');
const PDF_DIR = path.join(DATA_DIR, 'pdfs');
const CACHE_DIR = path.join(DATA_DIR, 'cache');

/**
 * Ensures required directories exist
 */
function ensureDirectories(): void {
    [DATA_DIR, PDF_DIR, CACHE_DIR].forEach(dir => {
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
    });
}

/**
 * Saves regulation metadata to cache
 */
function saveRegulationsCache(regulations: RegulationInfo[], type: string): void {
    const cachePath = path.join(CACHE_DIR, `${type}-regulations.json`);
    fs.writeFileSync(cachePath, JSON.stringify(regulations, null, 2));
}

/**
 * Loads cached regulation metadata
 */
function loadRegulationsCache(type: string): RegulationInfo[] | null {
    const cachePath = path.join(CACHE_DIR, `${type}-regulations.json`);
    if (fs.existsSync(cachePath)) {
        return JSON.parse(fs.readFileSync(cachePath, 'utf-8'));
    }
    return null;
}

// Main CLI program
program
    .name('lexipulse-scraper')
    .description('Indonesian law PDF scraper for RAG pipeline')
    .version('1.0.0');

/**
 * Scrape command - Full pipeline: crawl, download, extract, ingest
 */
program
    .command('scrape')
    .description('Scrape Indonesian law PDFs and ingest to Pinecone')
    .option('-t, --type <type>', 'Regulation type (uu, pp, perpres, permen, perban, perda)', 'uu')
    .option('-l, --limit <number>', 'Maximum number of regulations to process', '10')
    .option('-d, --delay <ms>', 'Delay between requests in milliseconds', '2000')
    .option('--skip-download', 'Skip downloading and use existing PDFs', false)
    .option('--skip-ingest', 'Skip ingestion to Pinecone', false)
    .action(async (options) => {
        console.log('\n🚀 LexiPulse Indonesian Law Scraper\n');
        console.log('='.repeat(50));

        ensureDirectories();

        const type = options.type as RegulationType;
        const limit = parseInt(options.limit, 10);
        const delayMs = parseInt(options.delay, 10);

        console.log(`📋 Configuration:`);
        console.log(`   Type: ${type.toUpperCase()}`);
        console.log(`   Limit: ${limit}`);
        console.log(`   Delay: ${delayMs}ms`);
        console.log('');

        try {
            // Step 1: Crawl URLs
            console.log('━'.repeat(50));
            console.log('STEP 1: Discovering regulations...');
            console.log('━'.repeat(50));

            let regulations = loadRegulationsCache(type);
            if (!regulations || regulations.length === 0) {
                regulations = await crawlRegulationType(type, { delayMs, limit });
                if (regulations.length > 0) {
                    saveRegulationsCache(regulations, type);
                }
            } else {
                console.log(`   📦 Using cached data: ${regulations.length} regulations`);
                regulations = regulations.slice(0, limit);
            }

            if (regulations.length === 0) {
                console.log('❌ No regulations found. Exiting.');
                return;
            }

            // Step 2: Download PDFs
            console.log('\n' + '━'.repeat(50));
            console.log('STEP 2: Downloading PDFs...');
            console.log('━'.repeat(50));

            let downloadedItems: Array<{ path: string; regulation: RegulationInfo }> = [];

            if (options.skipDownload) {
                console.log('   ⏭️  Skipping download (using existing PDFs)');
                // Check for existing PDFs
                for (const reg of regulations) {
                    const pdfPath = path.join(PDF_DIR, `${reg.slug}.pdf`);
                    if (fs.existsSync(pdfPath)) {
                        downloadedItems.push({ path: pdfPath, regulation: reg });
                    }
                }
            } else {
                const toDownload = filterAlreadyDownloaded(regulations, PDF_DIR);
                console.log(`   📥 ${toDownload.length} new PDFs to download (${regulations.length - toDownload.length} already exist)`);

                if (toDownload.length > 0) {
                    const results = await downloadBatch(toDownload, {
                        outputDir: PDF_DIR,
                        delayMs,
                        concurrency: 2,
                    });

                    // Collect successful downloads
                    for (const result of results) {
                        if (result.success) {
                            downloadedItems.push({
                                path: result.localPath,
                                regulation: result.regulation,
                            });
                        }
                    }
                }

                // Add already-existing PDFs
                for (const reg of regulations) {
                    if (!downloadedItems.find(d => d.regulation.slug === reg.slug)) {
                        const pdfPath = path.join(PDF_DIR, `${reg.slug}.pdf`);
                        if (fs.existsSync(pdfPath)) {
                            downloadedItems.push({ path: pdfPath, regulation: reg });
                        }
                    }
                }
            }

            if (downloadedItems.length === 0) {
                console.log('❌ No PDFs available. Exiting.');
                return;
            }

            // Step 3: Extract text
            console.log('\n' + '━'.repeat(50));
            console.log('STEP 3: Extracting text from PDFs...');
            console.log('━'.repeat(50));

            const documents = await extractBatch(downloadedItems);

            if (documents.length === 0) {
                console.log('❌ No text extracted. Exiting.');
                return;
            }

            // Step 4: Chunk documents
            console.log('\n' + '━'.repeat(50));
            console.log('STEP 4: Chunking documents...');
            console.log('━'.repeat(50));

            const chunks = chunkBatch(documents, {
                chunkSize: 1024,
                overlap: 128,
            });

            // Step 5: Ingest to Pinecone
            if (!options.skipIngest) {
                console.log('\n' + '━'.repeat(50));
                console.log('STEP 5: Ingesting to Pinecone...');
                console.log('━'.repeat(50));

                await ingestChunks(chunks, {
                    namespace: 'indonesian-laws',
                    batchSize: 50,
                });
            } else {
                console.log('\n⏭️  Skipping Pinecone ingestion');
            }

            // Summary
            console.log('\n' + '═'.repeat(50));
            console.log('📊 SUMMARY');
            console.log('═'.repeat(50));
            console.log(`   Regulations discovered: ${regulations.length}`);
            console.log(`   PDFs downloaded: ${downloadedItems.length}`);
            console.log(`   Documents extracted: ${documents.length}`);
            console.log(`   Chunks created: ${chunks.length}`);
            console.log('═'.repeat(50));
            console.log('\n✅ Scraping complete!\n');

        } catch (error) {
            console.error('\n❌ Error:', error instanceof Error ? error.message : error);
            process.exit(1);
        }
    });

/**
 * Crawl command - Only discover regulation URLs
 */
program
    .command('crawl')
    .description('Crawl and discover regulation URLs without downloading')
    .option('-t, --type <type>', 'Regulation type', 'uu')
    .option('-l, --limit <number>', 'Maximum regulations', '100')
    .option('-d, --delay <ms>', 'Request delay', '2000')
    .action(async (options) => {
        ensureDirectories();

        const type = options.type as RegulationType;
        const regulations = await crawlRegulationType(type, {
            delayMs: parseInt(options.delay, 10),
            limit: parseInt(options.limit, 10),
        });

        saveRegulationsCache(regulations, type);
        console.log(`\n📦 Cached ${regulations.length} regulations to ${CACHE_DIR}`);
    });

/**
 * Verify command - Test search against Pinecone
 */
program
    .command('verify')
    .description('Verify ingestion by searching Pinecone')
    .option('-q, --query <text>', 'Search query', 'undang-undang tentang pelayaran')
    .option('-k, --topk <number>', 'Number of results', '5')
    .action(async (options) => {
        console.log('\n🔍 Verifying Pinecone ingestion...\n');

        try {
            // Check index stats
            const stats = await getIndexStats();
            console.log('📊 Index Statistics:');
            console.log(`   Total vectors: ${stats.totalVectors}`);
            console.log('   Namespaces:', stats.namespaces);

            // Perform search
            console.log(`\n🔍 Searching: "${options.query}"`);
            const results = await searchChunks(options.query, {
                topK: parseInt(options.topk, 10),
            });

            if (results.length === 0) {
                console.log('\n⚠️  No results found. Index may be empty or query not matching.');
                return;
            }

            console.log(`\n📋 Top ${results.length} Results:\n`);
            for (const [i, result] of results.entries()) {
                console.log(`${i + 1}. [Score: ${result.score.toFixed(4)}]`);
                console.log(`   Title: ${result.metadata.title || 'N/A'}`);
                console.log(`   Type: ${result.metadata.type || 'N/A'} | Year: ${result.metadata.year || 'N/A'}`);
                console.log(`   Source: ${result.metadata.sourceUrl || 'N/A'}`);
                console.log(`   Text: ${result.text.substring(0, 200)}...`);
                console.log('');
            }

            console.log('✅ Verification complete!\n');
        } catch (error) {
            console.error('❌ Verification failed:', error instanceof Error ? error.message : error);
        }
    });

/**
 * Stats command - Show Pinecone index statistics
 */
program
    .command('stats')
    .description('Show Pinecone index statistics')
    .action(async () => {
        console.log('\n📊 Pinecone Index Statistics\n');

        try {
            const stats = await getIndexStats();
            console.log(`Total Vectors: ${stats.totalVectors}`);
            console.log('\nNamespaces:');
            for (const [name, count] of Object.entries(stats.namespaces)) {
                console.log(`  - ${name}: ${count} vectors`);
            }
            console.log('');
        } catch (error) {
            console.error('❌ Failed to get stats:', error instanceof Error ? error.message : error);
        }
    });

// Parse and run
program.parse();
