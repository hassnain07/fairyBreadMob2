# Google Play Data Safety — Fairybread & Fractions

> Prepared from code audit. Owner must verify each row before submitting to Play Console.
> Re-check whenever a new dependency is added (`npx expo-doctor`).

## Data collected and shared

| Data type (Play category) | Collected? | Shared with 3rd party? | Required / optional | Purpose |
|---|---|---|---|---|
| Name | Yes | No (processors only) | Required | Account creation, enrolment |
| Email address | Yes | No | Required | Account, communications |
| Phone number | Yes | No | Required (enrolment / emergency contacts) | Contact, safety |
| Address | Yes | No | Required (enrolment) | Enrolment records |
| User IDs | Yes | No | Required | Account identification |
| Photos (payment proof, product photos) | Yes | No | Optional | Payment verification, shop admin |
| Files and docs (proof PDFs) | Yes | No | Optional | Payment verification |
| Messages (in-app messages) | Yes | No | Optional | Parent / teacher communication |
| Reported message snapshots (message text, reporter name, reported name, reason) | Yes | No | Optional | Content moderation |
| Block lists (blocker/blocked user IDs) | Yes | No | Optional | Content moderation |
| Purchase history | Yes | No | Required | Bookings, payments, shop orders |
| Health or other sensitive info (child learning concerns) | Yes — confirm with owner | No | Optional | Tailoring teaching. Declare conservatively. |
| Device or other IDs (FCM token) | Yes | Processor: Google (Firebase Cloud Messaging) | Optional (push opt-in) | Push notifications |
| App interactions, crash logs, diagnostics | No — verify no SDK adds these | — | — | — |
| Financial info (card numbers) | No (bank transfer only) | — | — | — |
| Location, contacts, audio, video, calendar | No | — | — | — |

## Standard answers

| Question | Answer |
|---|---|
| Data encrypted in transit | Yes (HTTPS to Supabase) |
| Users can request deletion | Yes — in-app (Account → Delete my account) and at `https://fairybreadfractions.com.au/delete-account` |
| Data shared with third parties | Processors only (Supabase for hosting/storage, Google FCM for push). Not sold or shared for advertising. |
| Independent security review | No |

## Notes

- **Content moderation:** reported-message snapshots (message text, sender name, reporter name, reason, note) are stored in `content_reports` and retained for 12 months, then deleted. Block lists (`user_blocks`) are retained until the user unblocks or deletes their account. Both are covered in the privacy policy.
- **Processors vs sharing:** Supabase and Google FCM act as data processors on behalf of the developer. Under Play policy this is not "sharing" but must be stated accurately in the privacy policy.
- **Children's data:** collected from the parent (not the child). The app is not directed at children. Target audience is 18+.
- **Payments:** bank transfer only. No card numbers collected. Play Billing not required.
- **Ads:** none.
- **Account deletion URL:** `https://fairybreadfractions.com.au/delete-account` — must be live before submission.
- **Privacy policy URL:** `https://fairybreadfractions.com.au/privacy` — must be a public HTML page, no login required.
