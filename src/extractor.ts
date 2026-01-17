/**
 * PDF Text Extractor
 * 
 * This module handles extracting text content from PDF files
 * using pdf-parse library for downstream embedding and RAG.
 * 
 * @module extractor
 */

import * as fs from 'fs';
import pdfParse from 'pdf-parse';
import { RegulationInfo, ExtractedDocument } from './types';

/**
 * Extracts text from a PDF file
 * 
 * Reads a PDF file and extracts all text content along with
 * metadata like page count for document traceability.
 * 
 * @param pdfPath - Path to the PDF file
 * @param regulation - Associated regulation metadata
 * @returns Extracted document with text and metadata
 */
export async function extractTextFromPdf(
    pdfPath: string,
    regulation: RegulationInfo
): Promise<ExtractedDocument> {
    const pdfBuffer = fs.readFileSync(pdfPath);

    const pdfData = await pdfParse(pdfBuffer, {
        // Preserve some structure for better chunking
        pagerender: undefined,
    });

    // Clean up extracted text
    let text = pdfData.text;

    // Remove excessive whitespace while preserving paragraph breaks
    text = text
        .replace(/\r\n/g, '\n')
        .replace(/[ \t]+/g, ' ')
        .replace(/\n{3,}/g, '\n\n')
        .trim();

    return {
        regulation,
        text,
        pageCount: pdfData.numpages,
        extractedAt: new Date(),
    };
}

/**
 * Batch extracts text from multiple PDFs
 * 
 * @param pdfPaths - Array of objects with path and regulation info
 * @param onProgress - Progress callback
 * @returns Array of extracted documents
 */
export async function extractBatch(
    items: Array<{ path: string; regulation: RegulationInfo }>,
    onProgress?: (completed: number, total: number) => void
): Promise<ExtractedDocument[]> {
    const results: ExtractedDocument[] = [];
    let completed = 0;

    console.log(`\n📄 Extracting text from ${items.length} PDFs...`);

    for (const item of items) {
        try {
            const doc = await extractTextFromPdf(item.path, item.regulation);
            results.push(doc);
            completed++;

            console.log(`   ✅ [${completed}/${items.length}] ${item.regulation.slug} (${doc.pageCount} pages, ${doc.text.length} chars)`);
            onProgress?.(completed, items.length);
        } catch (error) {
            completed++;
            console.error(`   ❌ [${completed}/${items.length}] ${item.regulation.slug}: ${error instanceof Error ? error.message : error}`);
        }
    }

    console.log(`\n✅ Extracted ${results.length}/${items.length} documents`);
    return results;
}
