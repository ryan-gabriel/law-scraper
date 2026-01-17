/**
 * Pinecone Ingestor for RAG Pipeline
 * 
 * This module handles storing text chunks in Pinecone vector database
 * using the Pinecone SDK with integrated inference (serverless embeddings).
 * 
 * @module ingestor
 */

import { Pinecone } from '@pinecone-database/pinecone';
import dotenv from 'dotenv';
import { TextChunk } from './types';

dotenv.config();

// Pinecone client singleton
let pineconeClient: Pinecone | null = null;

/**
 * Gets or creates the Pinecone client
 */
function getPineconeClient(): Pinecone {
    if (!pineconeClient) {
        const apiKey = process.env.PINECONE_API_KEY;
        if (!apiKey) {
            throw new Error('PINECONE_API_KEY environment variable is required');
        }
        pineconeClient = new Pinecone({ apiKey });
    }
    return pineconeClient;
}

/**
 * Gets the index name from environment
 */
function getIndexName(): string {
    const indexName = process.env.PINECONE_INDEX || 'lexipulse-laws';
    return indexName;
}

/**
 * Upserts text chunks to Pinecone using integrated inference
 * 
 * Uses Pinecone's integrated inference to automatically embed text
 * and store in the vector database with metadata for RAG retrieval.
 * 
 * @param chunks - Array of text chunks to ingest
 * @param options - Ingestion options
 * @returns Number of chunks ingested
 */
export async function ingestChunks(
    chunks: TextChunk[],
    options: {
        namespace?: string;
        batchSize?: number;
        delayMs?: number;
        onProgress?: (completed: number, total: number) => void;
    } = {}
): Promise<number> {
    const {
        namespace = 'indonesian-laws',
        batchSize = 50,
        delayMs = 500,
        onProgress
    } = options;

    const pc = getPineconeClient();
    const indexName = getIndexName();
    const index = pc.index(indexName);

    console.log(`\n🔗 Ingesting ${chunks.length} chunks to Pinecone...`);
    console.log(`   Index: ${indexName}`);
    console.log(`   Namespace: ${namespace}`);

    let totalIngested = 0;

    // Process in batches
    for (let i = 0; i < chunks.length; i += batchSize) {
        const batch = chunks.slice(i, i + batchSize);

        // Format records for Pinecone integrated inference
        const records = batch.map(chunk => ({
            _id: chunk.id,
            text: chunk.text,
            // Metadata fields
            regulationId: chunk.metadata.regulationId,
            title: chunk.metadata.title,
            type: chunk.metadata.type,
            year: chunk.metadata.year,
            number: chunk.metadata.number,
            sourceUrl: chunk.metadata.sourceUrl,
            chunkIndex: chunk.metadata.chunkIndex,
            totalChunks: chunk.metadata.totalChunks,
        }));

        try {
            // Use upsertRecords for integrated inference
            await index.namespace(namespace).upsertRecords(records);

            totalIngested += batch.length;
            console.log(`   ✅ Batch ${Math.floor(i / batchSize) + 1}: Ingested ${batch.length} chunks (Total: ${totalIngested})`);
            onProgress?.(totalIngested, chunks.length);
        } catch (error) {
            console.error(`   ❌ Batch ${Math.floor(i / batchSize) + 1} failed:`, error instanceof Error ? error.message : error);
        }

        // Delay between batches to avoid rate limiting
        if (i + batchSize < chunks.length) {
            await new Promise(resolve => setTimeout(resolve, delayMs));
        }
    }

    console.log(`\n✅ Ingestion complete: ${totalIngested} chunks stored in Pinecone`);
    return totalIngested;
}

/**
 * Searches for relevant chunks in Pinecone
 * 
 * Performs a similarity search using integrated inference
 * and returns matching chunks with their metadata.
 * 
 * @param query - The search query
 * @param options - Search options
 * @returns Array of search results with text and metadata
 */
export async function searchChunks(
    query: string,
    options: {
        namespace?: string;
        topK?: number;
    } = {}
): Promise<Array<{ id: string; score: number; text: string; metadata: Record<string, unknown> }>> {
    const { namespace = 'indonesian-laws', topK = 5 } = options;

    const pc = getPineconeClient();
    const indexName = getIndexName();
    const index = pc.index(indexName);

    console.log(`\n🔍 Searching for: "${query}"`);

    try {
        // Use searchRecords for integrated inference search
        const results = await index.namespace(namespace).searchRecords({
            query: { topK, inputs: { text: query } },
            fields: ['text', 'regulationId', 'title', 'type', 'year', 'sourceUrl', 'chunkIndex'],
        });

        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const hits = (results.result?.hits || []) as any[];

        console.log(`   Found ${hits.length} results`);

        return hits.map((hit) => ({
            id: hit._id as string,
            score: hit._score as number,
            text: (hit.fields?.text as string) || '',
            metadata: (hit.fields || {}) as Record<string, unknown>,
        }));
    } catch (error) {
        console.error('Search failed:', error instanceof Error ? error.message : error);
        return [];
    }
}

/**
 * Gets index statistics
 */
export async function getIndexStats(): Promise<{ totalVectors: number; namespaces: Record<string, number> }> {
    const pc = getPineconeClient();
    const indexName = getIndexName();
    const index = pc.index(indexName);

    try {
        const stats = await index.describeIndexStats();
        const namespaces: Record<string, number> = {};

        if (stats.namespaces) {
            for (const [name, ns] of Object.entries(stats.namespaces)) {
                namespaces[name] = ns.recordCount || 0;
            }
        }

        return {
            totalVectors: stats.totalRecordCount || 0,
            namespaces,
        };
    } catch (error) {
        console.error('Failed to get index stats:', error);
        return { totalVectors: 0, namespaces: {} };
    }
}
