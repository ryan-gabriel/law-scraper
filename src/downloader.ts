/**
 * PDF Downloader for Indonesian Regulations
 * 
 * This module handles downloading PDF files from peraturan.go.id
 * with rate limiting, resume capability, and progress tracking.
 * 
 * @module downloader
 */

import axios from 'axios';
import * as fs from 'fs';
import * as path from 'path';
import pLimit from 'p-limit';
import { RegulationInfo, DownloadResult } from './types';

/**
 * Ensures the output directory exists
 * 
 * @param dir - Directory path to create
 */
function ensureDirectory(dir: string): void {
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
}

/**
 * Downloads a single PDF file
 * 
 * Downloads a regulation PDF from peraturan.go.id and saves it locally.
 * Skips download if file already exists (resume capability).
 * 
 * @param regulation - The regulation to download
 * @param outputDir - Directory to save the PDF
 * @returns Download result with success status and file path
 */
export async function downloadPdf(
    regulation: RegulationInfo,
    outputDir: string
): Promise<DownloadResult> {
    const filename = `${regulation.slug}.pdf`;
    const localPath = path.join(outputDir, filename);

    // Check if already downloaded (resume capability)
    if (fs.existsSync(localPath)) {
        const stats = fs.statSync(localPath);
        if (stats.size > 0) {
            return {
                regulation,
                localPath,
                success: true,
                fileSize: stats.size,
            };
        }
    }

    try {
        const response = await axios.get(regulation.pdfUrl, {
            responseType: 'arraybuffer',
            headers: {
                'User-Agent': 'LexiPulse Legal Document Crawler (Educational Purpose)',
                'Accept': 'application/pdf',
            },
            timeout: 60000, // 60 second timeout for large PDFs
        });

        // Save to file
        ensureDirectory(outputDir);
        fs.writeFileSync(localPath, response.data);

        return {
            regulation,
            localPath,
            success: true,
            fileSize: response.data.length,
        };
    } catch (error) {
        const errorMessage = error instanceof Error ? error.message : 'Unknown error';
        return {
            regulation,
            localPath,
            success: false,
            error: errorMessage,
        };
    }
}

/**
 * Downloads multiple PDFs with concurrency control
 * 
 * Downloads a batch of regulation PDFs with configurable concurrency
 * and rate limiting to avoid overwhelming the server.
 * 
 * @param regulations - Array of regulations to download
 * @param options - Download options
 * @returns Array of download results
 */
export async function downloadBatch(
    regulations: RegulationInfo[],
    options: {
        outputDir: string;
        concurrency?: number;
        delayMs?: number;
        onProgress?: (completed: number, total: number, current: RegulationInfo) => void;
    }
): Promise<DownloadResult[]> {
    const {
        outputDir,
        concurrency = 2,
        delayMs = 2000,
        onProgress
    } = options;

    ensureDirectory(outputDir);

    const limit = pLimit(concurrency);
    const results: DownloadResult[] = [];
    let completed = 0;

    console.log(`\n📥 Downloading ${regulations.length} PDFs...`);
    console.log(`   Output: ${outputDir}`);
    console.log(`   Concurrency: ${concurrency}, Delay: ${delayMs}ms`);

    const downloadTasks = regulations.map((regulation, index) =>
        limit(async () => {
            // Rate limiting between downloads
            if (index > 0) {
                await new Promise(resolve => setTimeout(resolve, delayMs));
            }

            const result = await downloadPdf(regulation, outputDir);
            completed++;

            if (result.success) {
                const sizeKB = result.fileSize ? Math.round(result.fileSize / 1024) : 0;
                console.log(`   ✅ [${completed}/${regulations.length}] ${regulation.slug} (${sizeKB}KB)`);
            } else {
                console.log(`   ❌ [${completed}/${regulations.length}] ${regulation.slug}: ${result.error}`);
            }

            onProgress?.(completed, regulations.length, regulation);
            results.push(result);

            return result;
        })
    );

    await Promise.all(downloadTasks);

    const successful = results.filter(r => r.success).length;
    const failed = results.filter(r => !r.success).length;
    console.log(`\n✅ Download complete: ${successful} successful, ${failed} failed`);

    return results;
}

/**
 * Gets list of already downloaded PDFs
 * 
 * @param outputDir - Directory to check
 * @returns Set of regulation slugs that are already downloaded
 */
export function getDownloadedSlugs(outputDir: string): Set<string> {
    const slugs = new Set<string>();

    if (!fs.existsSync(outputDir)) {
        return slugs;
    }

    const files = fs.readdirSync(outputDir);
    for (const file of files) {
        if (file.endsWith('.pdf')) {
            const slug = file.replace('.pdf', '');
            slugs.add(slug);
        }
    }

    return slugs;
}

/**
 * Filters out regulations that are already downloaded
 * 
 * @param regulations - Array of regulations to filter
 * @param outputDir - Directory to check for existing downloads
 * @returns Array of regulations that need to be downloaded
 */
export function filterAlreadyDownloaded(
    regulations: RegulationInfo[],
    outputDir: string
): RegulationInfo[] {
    const downloaded = getDownloadedSlugs(outputDir);
    return regulations.filter(r => !downloaded.has(r.slug));
}
