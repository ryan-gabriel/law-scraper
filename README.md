# LexiPulse Indonesian Law Scraper

A web scraper to download Indonesian law PDFs from [peraturan.go.id](https://peraturan.go.id/) and ingest them to Pinecone for RAG (Retrieval-Augmented Generation) queries.

## Features

- 📋 **URL Discovery**: Crawls paginated listing pages to discover regulation URLs
- 📥 **PDF Download**: Downloads PDFs with rate limiting and resume capability
- 📄 **Text Extraction**: Converts PDFs to plain text using pdf-parse
- ✂️ **Smart Chunking**: Splits text into overlapping chunks for optimal embedding
- 🔗 **Pinecone Integration**: Stores chunks with metadata using integrated inference

## Quick Start

### 1. Install Dependencies

```bash
npm install
```

### 2. Configure Environment

Copy `.env.example` to `.env` and add your Pinecone API key:

```bash
cp .env.example .env
```

Edit `.env`:
```
PINECONE_API_KEY=your_api_key_here
PINECONE_INDEX=lexipulse-laws
```

### 3. Run the Scraper

Scrape 10 regulations (default):
```bash
npm run scrape -- --type uu --limit 10
```

Options:
- `-t, --type <type>`: Regulation type (uu, pp, perpres, permen, perban, perda)
- `-l, --limit <number>`: Maximum regulations to process
- `-d, --delay <ms>`: Delay between requests (default: 2000ms)
- `--skip-download`: Use existing PDFs
- `--skip-ingest`: Skip Pinecone ingestion

### 4. Verify Ingestion

```bash
npm run verify -- --query "undang-undang pertambangan mineral"
```

## CLI Commands

| Command | Description |
|---------|-------------|
| `npm run scrape` | Full pipeline: crawl, download, extract, ingest |
| `npm run dev crawl` | Only discover regulation URLs |
| `npm run dev verify` | Search Pinecone for testing |
| `npm run dev stats` | Show Pinecone index statistics |

## Project Structure

```
scraper/
├── src/
│   ├── index.ts      # CLI entry point
│   ├── crawler.ts    # URL discovery
│   ├── downloader.ts # PDF download
│   ├── extractor.ts  # PDF to text
│   ├── chunker.ts    # Text chunking
│   ├── ingestor.ts   # Pinecone storage
│   └── types.ts      # TypeScript interfaces
├── data/
│   ├── pdfs/         # Downloaded PDFs
│   └── cache/        # Crawled metadata
└── package.json
```

## Regulation Types

| Code | Name | Count |
|------|------|-------|
| `uu` | Undang-Undang (Laws) | ~1,909 |
| `perppu` | PERPPU (Emergency Laws) | ~218 |
| `pp` | Peraturan Pemerintah (Government Regulations) | ~4,972 |
| `perpres` | Peraturan Presiden (Presidential Regulations) | ~2,618 |
| `permen` | Peraturan Menteri (Ministerial Regulations) | ~19,901 |
| `perban` | Peraturan Badan/Lembaga (Agency Regulations) | ~6,701 |
| `perda` | Peraturan Daerah (Regional Regulations) | ~19,726 |

## Notes

- Rate limiting is enabled by default (2s delay between requests)
- Downloaded PDFs are stored locally for resume capability
- Metadata includes: title, type, year, number, source URL
- Uses Pinecone's multilingual-e5-large model for embeddings
