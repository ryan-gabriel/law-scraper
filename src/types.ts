/**
 * Type definitions for Indonesian Law Scraper
 * 
 * These interfaces define the data structures used throughout the scraping
 * and ingestion pipeline for legal document traceability.
 */

/**
 * Regulation types available on peraturan.go.id
 */
export type RegulationType =
    | 'uu'      // Undang-Undang (Laws)
    | 'perppu'  // PERPPU (Emergency Laws)
    | 'pp'      // Peraturan Pemerintah (Government Regulations)
    | 'perpres' // Peraturan Presiden (Presidential Regulations)
    | 'permen'  // Peraturan Menteri (Ministerial Regulations)
    | 'perban'  // Peraturan Badan/Lembaga (Agency Regulations)
    | 'perda';  // Peraturan Daerah (Regional Regulations)

/**
 * Metadata for a discovered regulation
 */
export interface RegulationInfo {
    /** Unique identifier derived from the slug */
    id: string;
    /** Full title of the regulation */
    title: string;
    /** Type of regulation (uu, pp, perpres, etc.) */
    type: RegulationType;
    /** Year of publication */
    year: number;
    /** Regulation number within the year */
    number: number;
    /** URL to the detail page */
    detailUrl: string;
    /** Direct URL to the PDF file */
    pdfUrl: string;
    /** URL slug for identification */
    slug: string;
}

/**
 * Result of PDF download operation
 */
export interface DownloadResult {
    /** The regulation that was downloaded */
    regulation: RegulationInfo;
    /** Local file path where PDF was saved */
    localPath: string;
    /** Whether download was successful */
    success: boolean;
    /** Error message if download failed */
    error?: string;
    /** File size in bytes */
    fileSize?: number;
}

/**
 * Extracted text from a PDF
 */
export interface ExtractedDocument {
    /** The source regulation */
    regulation: RegulationInfo;
    /** Raw extracted text */
    text: string;
    /** Number of pages in the PDF */
    pageCount: number;
    /** Extraction timestamp */
    extractedAt: Date;
}

/**
 * A chunk of text ready for embedding
 */
export interface TextChunk {
    /** Unique chunk ID */
    id: string;
    /** The text content of this chunk */
    text: string;
    /** Metadata for the chunk */
    metadata: ChunkMetadata;
}

/**
 * Metadata attached to each chunk for RAG queries
 */
export interface ChunkMetadata {
    /** Original regulation ID */
    regulationId: string;
    /** Regulation title */
    title: string;
    /** Regulation type */
    type: RegulationType;
    /** Publication year */
    year: number;
    /** Regulation number */
    number: number;
    /** Source PDF URL */
    sourceUrl: string;
    /** Position of this chunk in the document */
    chunkIndex: number;
    /** Total chunks in the document */
    totalChunks: number;
}

/**
 * Configuration for the scraper
 */
export interface ScraperConfig {
    /** Delay between requests in milliseconds */
    delayMs: number;
    /** Maximum concurrent downloads */
    concurrency: number;
    /** Types of regulations to scrape */
    types: RegulationType[];
    /** Maximum number of regulations to process (0 = unlimited) */
    limit: number;
    /** Directory to store downloaded PDFs */
    outputDir: string;
}

/**
 * Progress tracking for scraping operations
 */
export interface ScrapeProgress {
    /** Total regulations discovered */
    discovered: number;
    /** Successfully downloaded */
    downloaded: number;
    /** Successfully extracted */
    extracted: number;
    /** Successfully ingested to Pinecone */
    ingested: number;
    /** Failed operations */
    failed: number;
    /** Current status message */
    status: string;
}
