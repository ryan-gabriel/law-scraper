/**
 * Text Chunker for RAG Pipeline
 * 
 * This module handles splitting extracted text into chunks suitable
 * for embedding and vector storage. Uses overlapping chunks to preserve
 * context across chunk boundaries.
 * 
 * @module chunker
 */

import { ExtractedDocument, TextChunk, ChunkMetadata } from './types';

/**
 * Default chunking configuration
 */
const DEFAULT_CHUNK_SIZE = 1024; // ~1024 characters per chunk
const DEFAULT_CHUNK_OVERLAP = 128; // 128 character overlap

/**
 * Splits text into overlapping chunks
 * 
 * Creates chunks of specified size with overlap to ensure context
 * is preserved across chunk boundaries for better RAG retrieval.
 * 
 * @param text - The text to chunk
 * @param chunkSize - Maximum size of each chunk
 * @param overlap - Number of characters to overlap between chunks
 * @returns Array of text chunks
 */
function splitIntoChunks(
    text: string,
    chunkSize: number = DEFAULT_CHUNK_SIZE,
    overlap: number = DEFAULT_CHUNK_OVERLAP
): string[] {
    const chunks: string[] = [];

    if (text.length <= chunkSize) {
        return [text];
    }

    let start = 0;
    while (start < text.length) {
        let end = start + chunkSize;

        // Try to break at a sentence or paragraph boundary
        if (end < text.length) {
            // Look for a good break point (newline, period, etc.)
            const breakPoints = ['\n\n', '\n', '. ', '; ', ', '];
            let foundBreak = false;

            for (const breakPoint of breakPoints) {
                const breakIndex = text.lastIndexOf(breakPoint, end);
                if (breakIndex > start + chunkSize / 2) {
                    end = breakIndex + breakPoint.length;
                    foundBreak = true;
                    break;
                }
            }

            // If no good break point, just use the chunk size
            if (!foundBreak) {
                end = start + chunkSize;
            }
        } else {
            end = text.length;
        }

        const chunk = text.slice(start, end).trim();
        if (chunk.length > 0) {
            chunks.push(chunk);
        }

        // Move start position with overlap
        start = end - overlap;
        if (start < 0) start = 0;

        // Prevent infinite loop
        if (start >= text.length) break;
        if (end >= text.length) break;
    }

    return chunks;
}

/**
 * Chunks an extracted document for embedding
 * 
 * Takes an extracted document and creates text chunks with full
 * metadata for storage in Pinecone. Each chunk includes the regulation
 * metadata for traceability in RAG queries.
 * 
 * @param document - The extracted document to chunk
 * @param options - Chunking options
 * @returns Array of text chunks with metadata
 */
export function chunkDocument(
    document: ExtractedDocument,
    options: {
        chunkSize?: number;
        overlap?: number;
    } = {}
): TextChunk[] {
    const { chunkSize = DEFAULT_CHUNK_SIZE, overlap = DEFAULT_CHUNK_OVERLAP } = options;

    const textChunks = splitIntoChunks(document.text, chunkSize, overlap);

    return textChunks.map((text, index) => {
        const metadata: ChunkMetadata = {
            regulationId: document.regulation.id,
            title: document.regulation.title,
            type: document.regulation.type,
            year: document.regulation.year,
            number: document.regulation.number,
            sourceUrl: document.regulation.pdfUrl,
            chunkIndex: index,
            totalChunks: textChunks.length,
        };

        return {
            id: `${document.regulation.slug}-chunk-${index}`,
            text,
            metadata,
        };
    });
}

/**
 * Chunks multiple documents in batch
 * 
 * @param documents - Array of extracted documents
 * @param options - Chunking options
 * @returns Array of all text chunks from all documents
 */
export function chunkBatch(
    documents: ExtractedDocument[],
    options: {
        chunkSize?: number;
        overlap?: number;
    } = {}
): TextChunk[] {
    console.log(`\n✂️  Chunking ${documents.length} documents...`);

    const allChunks: TextChunk[] = [];

    for (const doc of documents) {
        const chunks = chunkDocument(doc, options);
        allChunks.push(...chunks);
        console.log(`   📝 ${doc.regulation.slug}: ${chunks.length} chunks`);
    }

    console.log(`\n✅ Created ${allChunks.length} total chunks`);
    return allChunks;
}
