// Client-side document intent matching for natural-language fetch queries.
import type { ListedDocument } from '@/components/vaultDocuments';
import type { PersonalDocType } from './types';

/** Common aliases for Indian and international identity documents and receipts. */
const DOCUMENT_ALIASES: Readonly<Record<string, PersonalDocType[]>> = {
  pan: ['pan'],
  'pan card': ['pan'],
  'permanent account number': ['pan'],
  aadhaar: ['aadhaar'],
  aadhar: ['aadhaar'],
  uidai: ['aadhaar'],
  passport: ['passport'],
  'driving licence': ['driving_license'],
  'driver license': ['driving_license'],
  'drivers license': ['driving_license'],
  'driving license': ['driving_license'],
  dl: ['driving_license'],
  'voter id': ['other'],
  'voter card': ['other'],
  insurance: ['insurance'],
  policy: ['insurance'],
  certificate: ['certificate'],
  'birth certificate': ['certificate'],
  'marriage certificate': ['certificate'],
};

/**
 * Matches a natural-language query against unlocked documents.
 * Returns the best match or null if no match found.
 * 
 * Examples:
 * - "pan" / "pan card" → matches PAN document
 * - "aadhaar" / "aadhar" → matches Aadhaar document
 * - "passport" → matches passport
 * - "ACME Corp" → matches document with merchant/title containing "ACME Corp"
 */
export function matchDocumentQuery(
  query: string,
  unlockedDocuments: ListedDocument[]
): ListedDocument | null {
  if (unlockedDocuments.length === 0) return null;

  const normalized = query.trim().toLowerCase();
  if (normalized === '') return null;

  // First, check for exact document type aliases
  const aliasedTypes = DOCUMENT_ALIASES[normalized];
  if (aliasedTypes !== undefined) {
    for (const docType of aliasedTypes) {
      const match = unlockedDocuments.find((doc) => doc.doc_type === docType);
      if (match !== undefined) return match;
    }
  }

  // Check for doc_type match (e.g., "pan", "aadhaar")
  const typeMatch = unlockedDocuments.find((doc) => doc.doc_type === normalized);
  if (typeMatch !== undefined) return typeMatch;

  // Check for partial doc_type match (e.g., "driving" matches "driving_license")
  const partialTypeMatch = unlockedDocuments.find((doc) => 
    doc.doc_type.includes(normalized) || normalized.includes(doc.doc_type)
  );
  if (partialTypeMatch !== undefined) return partialTypeMatch;

  // Check for title match (case-insensitive substring)
  const titleMatch = unlockedDocuments.find((doc) => 
    doc.title?.toLowerCase().includes(normalized)
  );
  if (titleMatch !== undefined) return titleMatch;

  // Check for holder name match
  const holderMatch = unlockedDocuments.find((doc) => 
    doc.holder_name?.toLowerCase().includes(normalized)
  );
  if (holderMatch !== undefined) return holderMatch;

  return null;
}

/**
 * Extracts fetch intent from a chat message.
 * Returns the document type/name if the message is a fetch request, otherwise null.
 * 
 * Patterns:
 * - "fetch my [document]"
 * - "show my [document]"
 * - "get my [document]"
 * - "give me my [document]"
 * - "[document]" (direct query)
 */
export function extractFetchIntent(message: string): string | null {
  const normalized = message.trim().toLowerCase();
  
  // Match fetch patterns
  const fetchPatterns = [
    /^(?:fetch|show|get|give me|display|open)\s+(?:my\s+)?(.+)$/i,
    /^(?:i need|i want|show)\s+(?:my\s+)?(.+)$/i,
  ];

  for (const pattern of fetchPatterns) {
    const match = normalized.match(pattern);
    if (match !== null) {
      return match[1]?.trim() ?? null;
    }
  }

  // If no explicit fetch verb, check if it's a direct document type query
  const directMatch = Object.keys(DOCUMENT_ALIASES).find((alias) => 
    normalized === alias || normalized === `my ${alias}`
  );
  if (directMatch !== undefined) return directMatch;

  return null;
}
