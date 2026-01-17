/**
 * URL Crawler for peraturan.go.id
 * 
 * This module handles discovery of regulation URLs by crawling the paginated
 * listing pages of the Indonesian government regulation database.
 * 
 * @module crawler
 */

import axios from 'axios';
import * as cheerio from 'cheerio';
import { RegulationInfo, RegulationType } from './types';

const BASE_URL = 'https://peraturan.go.id';

/**
 * Extracts regulation information from a listing page
 * 
 * Parses the HTML of a regulation listing page and extracts
 * metadata for each regulation including title, URLs, and type.
 * 
 * @param html - The HTML content of the listing page
 * @param type - The regulation type being crawled
 * @returns Array of regulation info objects
 */
function parseListingPage(html: string, type: RegulationType): RegulationInfo[] {
    const $ = cheerio.load(html);
    const regulations: RegulationInfo[] = [];

    // Each regulation card contains the title and PDF link
    // The structure on peraturan.go.id shows regulations in card format
    $('a[href*="/id/"]').each((_, element) => {
        const $el = $(element);
        const href = $el.attr('href');

        if (!href || !href.includes(`/${type}-no-`)) return;

        // Extract slug from URL (e.g., "uu-no-107-tahun-2024")
        const slugMatch = href.match(/\/id\/([a-z]+-no-\d+-tahun-\d+)/);
        if (!slugMatch) return;

        const slug = slugMatch[1];
        const title = $el.text().trim();

        // Skip if title is empty or just navigation text
        if (!title || title.length < 10) return;

        // Parse year and number from slug
        const yearMatch = slug.match(/tahun-(\d+)/);
        const numberMatch = slug.match(/-no-(\d+)-/);

        if (!yearMatch || !numberMatch) return;

        const year = parseInt(yearMatch[1], 10);
        const number = parseInt(numberMatch[1], 10);

        // Construct PDF URL
        const pdfUrl = `${BASE_URL}/files/${slug}.pdf`;
        const detailUrl = `${BASE_URL}/id/${slug}`;

        // Avoid duplicates
        const existing = regulations.find(r => r.slug === slug);
        if (existing) return;

        regulations.push({
            id: slug,
            title,
            type,
            year,
            number,
            detailUrl,
            pdfUrl,
            slug,
        });
    });

    return regulations;
}

/**
 * Gets the total number of pages for a regulation type
 * 
 * @param html - The HTML content of the first listing page
 * @returns The total number of pages
 */
function getTotalPages(html: string): number {
    const $ = cheerio.load(html);
    let maxPage = 1;

    // Find pagination links
    $('a[href*="?page="]').each((_, element) => {
        const href = $(element).attr('href');
        const pageMatch = href?.match(/page=(\d+)/);
        if (pageMatch) {
            const page = parseInt(pageMatch[1], 10);
            if (page > maxPage) maxPage = page;
        }
    });

    return maxPage;
}

/**
 * Crawls all listing pages for a regulation type
 * 
 * Iterates through paginated listing pages and extracts regulation
 * information. Implements rate limiting between requests.
 * 
 * @param type - The regulation type to crawl (uu, pp, perpres, etc.)
 * @param options - Crawling options
 * @returns Array of all discovered regulations
 */
export async function crawlRegulationType(
    type: RegulationType,
    options: {
        delayMs?: number;
        limit?: number;
        onProgress?: (page: number, total: number, found: number) => void;
    } = {}
): Promise<RegulationInfo[]> {
    const { delayMs = 2000, limit = 0, onProgress } = options;
    const allRegulations: RegulationInfo[] = [];

    console.log(`\n📋 Crawling ${type.toUpperCase()} regulations...`);

    // Fetch first page to determine total pages
    const firstPageUrl = `${BASE_URL}/${type}`;
    const firstResponse = await axios.get(firstPageUrl, {
        headers: {
            'User-Agent': 'LexiPulse Legal Document Crawler (Educational Purpose)',
            'Accept': 'text/html',
        },
    });

    const totalPages = getTotalPages(firstResponse.data);
    console.log(`   Found ${totalPages} pages to crawl`);

    // Parse first page
    const firstPageRegulations = parseListingPage(firstResponse.data, type);
    allRegulations.push(...firstPageRegulations);
    onProgress?.(1, totalPages, allRegulations.length);

    // Check limit
    if (limit > 0 && allRegulations.length >= limit) {
        return allRegulations.slice(0, limit);
    }

    // Crawl remaining pages
    for (let page = 2; page <= totalPages; page++) {
        // Rate limiting
        await new Promise(resolve => setTimeout(resolve, delayMs));

        try {
            const pageUrl = `${BASE_URL}/${type}?page=${page}`;
            const response = await axios.get(pageUrl, {
                headers: {
                    'User-Agent': 'LexiPulse Legal Document Crawler (Educational Purpose)',
                    'Accept': 'text/html',
                },
            });

            const pageRegulations = parseListingPage(response.data, type);
            allRegulations.push(...pageRegulations);

            onProgress?.(page, totalPages, allRegulations.length);
            console.log(`   Page ${page}/${totalPages}: Found ${pageRegulations.length} regulations (Total: ${allRegulations.length})`);

            // Check limit
            if (limit > 0 && allRegulations.length >= limit) {
                console.log(`   Reached limit of ${limit} regulations`);
                return allRegulations.slice(0, limit);
            }
        } catch (error) {
            console.error(`   ❌ Error crawling page ${page}:`, error instanceof Error ? error.message : error);
        }
    }

    console.log(`✅ Crawled ${allRegulations.length} ${type.toUpperCase()} regulations`);
    return allRegulations;
}

/**
 * Crawls multiple regulation types
 * 
 * @param types - Array of regulation types to crawl
 * @param options - Crawling options
 * @returns Array of all discovered regulations across all types
 */
export async function crawlMultipleTypes(
    types: RegulationType[],
    options: {
        delayMs?: number;
        limit?: number;
    } = {}
): Promise<RegulationInfo[]> {
    const allRegulations: RegulationInfo[] = [];

    for (const type of types) {
        const regulations = await crawlRegulationType(type, {
            ...options,
            limit: options.limit ? options.limit - allRegulations.length : 0,
        });
        allRegulations.push(...regulations);

        if (options.limit && allRegulations.length >= options.limit) {
            break;
        }
    }

    return allRegulations;
}
