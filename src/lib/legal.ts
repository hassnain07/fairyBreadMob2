// src/lib/legal.ts
// Single source of truth for legal URLs used across the app and Play Store listing.
//
// OWNER ACTION REQUIRED before Play Store submission:
//   1. Confirm the domain fairybreadfractions.com.au is live.
//   2. Publish /privacy, /terms, and /delete-account as real HTML pages.
//   3. The Play Data Safety form and store listing both reference PRIVACY_URL.
//   4. The Play "account deletion" link must point to DELETE_ACCOUNT_URL.

export const PRIVACY_URL        = 'https://fairybreadfractions.com.au/privacy';
export const TERMS_URL          = 'https://fairybreadfractions.com.au/terms';
export const DELETE_ACCOUNT_URL = 'https://fairybreadfractions.com.au/delete-account';
