# Google Play Compliance Tasks: Fairybread & Fractions (Expo app)

Audience: the coding agent. Work top to bottom. P0 items are likely rejection or blocking reasons. Do them first.
Policy facts below were checked against Google's Play Console Help in December 2026. Re-check linked pages before submitting, because Play policy changes often.

## 0. What the audit found

| Fact | Where | Compliance relevance |
|---|---|---|
| Package `au.fairybread.app`, Expo SDK 58, RN 0.88, version `1.0.0` | `app.config.ts` | Must target API 36 |
| Users create accounts inside the app (parents sign up; staff are invited) | `src/features/auth` | Account deletion policy applies |
| `deleteMyAccount()` throws `'Not yet implemented'` | `src/lib/data/supabase/admin.ts:57` | P0: no deletion exists |
| `AccountPage` only shows name, email and Sign Out | `src/features/parent/screens/AccountPage.tsx` | No delete option, no privacy link |
| Android permissions declared: `INTERNET, ACCESS_NETWORK_STATE, CAMERA, POST_NOTIFICATIONS` | `app.config.ts` | `CAMERA` is declared but the code only uses `launchImageLibraryAsync` and `DocumentPicker`. Remove it. |
| `expo-image-picker` plugin | `app.config.ts` | By default can add `CAMERA` and `RECORD_AUDIO` to the manifest |
| Welcome screen says "By continuing you agree to our Terms & Privacy Policy" as plain text, not links | `WelcomeScreen.tsx:92` | Needs working links |
| Privacy Policy and Terms exist only as admin-uploaded documents opened from the Enrolment screen | `EnrolmentPage.tsx`, `AdminSettingsPage.tsx` | Play needs a public URL that works without login |
| In-app messaging between parent, teacher and staff | `ChatDetailPage.tsx`, `messaging.ts` | User Generated Content policy may apply (report and block) |
| Push via `@react-native-firebase/messaging` | `src/lib/push` | Data Safety declaration, runtime-permission UX |
| `eas.json` `production` profile has `EXPO_PUBLIC_APP_ENV: "dev"` | `eas.json` | Wrong environment flag in the release build |
| Dev-only screens (`DevLogin`, `Debug*`, `DesignGallery`) exist in `src/features` | not wired in navigation | Confirm they are not reachable in release |
| Collected data: parent name, email, phone, address, emergency contacts, child name, year level, school, learning concerns, payment proof images, messages, push token | `EnrolmentPage.tsx`, `payments.ts` | Data Safety form and privacy policy |
| Payments are manual bank transfer plus proof upload. Physical goods (shop) and in-person classes. | `payments.ts`, `shop.ts` | Play Billing is not required, see 2.4 |

---

## P0: Must be done before any production submission

### 1.1 Account deletion (in-app AND web)

**Policy:** Apps that let users create an account in-app must let them request deletion of the account and associated data from inside the app, and must also provide a public web link where users can request deletion without reinstalling the app. That link is entered in the Data Safety form. Data tied to the account must be deleted, or you must clearly disclose what is retained and why (legal, fraud, security). Source: https://support.google.com/googleplay/android-developer/answer/13327111

**A. Backend: Supabase Edge Function `delete-account`**

1. Create `supabase/functions/delete-account/index.ts`. Authenticate the caller from the `Authorization` JWT. Never accept a user id from the request body.
2. Use the service-role client to do the deletion.
3. Business rules (confirm each with the owner and put the result in the privacy policy):
   - **Parent accounts:** delete the profile, the `family_members` row, the auth user, uploaded proof files in the `payment-proofs` bucket under `{familyId}/`, push tokens, notifications and messages authored by the user. If the family has no other member, also delete the family, children, enrolment records, bookings, reports and assessments.
   - **Records that may need legal retention:** payments and invoices. Australian businesses commonly keep financial records for 5 years. Do not hard-delete those rows. Anonymise them instead by nulling or replacing name, email, phone and address fields and detaching `profile_id`. Disclose this retention in the privacy policy.
   - **Teacher or admin accounts:** block deletion of the last remaining admin, and return error code `last_admin`. Teachers with future sessions return `has_future_sessions` and must ask an admin to reassign first.
   - **Pending money or live bookings:** do not silently destroy them. Return `has_pending_payments` or `has_active_bookings` with a clear message ("Please contact the studio to settle your outstanding payment first"), or define an explicit policy and document it.
4. Inspect `supabase/0001_consolidated_schema.sql` before writing the function. Foreign keys are mixed (`on delete cascade`, `set null`, `restrict`). `school_terms` uses `restrict`. Write the deletion order explicitly and test it on a throwaway account.
5. Return `{ ok: true }` or `{ error: '<code>' }`.

**B. App**

1. Implement `deleteMyAccount` in `src/lib/data/supabase/admin.ts` to call `sb.functions.invoke('delete-account')`. Add deletion error codes to `src/lib/data/errors.ts`.
2. In `AccountPage.tsx`, add a "Delete account" section below Sign Out:
   - A destructive-styled button, "Delete my account".
   - A confirmation modal that explains what is deleted, what is retained (payment records, anonymised) and that it cannot be undone. Require the user to type `DELETE`, or re-enter their password, before the button enables.
   - On success, call `signOut()` and reset navigation to the Welcome screen.
   - On a coded error, show the matching message.
   - Reachable for parent, teacher and admin, since `AccountPage` is shared by all three roles.
3. Remove or fix any caller that relies on the old "not implemented" throw.

**C. Web resource (needed for the Data Safety form)**

Create a public page, for example `https://<your-domain>/delete-account`, that requires no app install. It must:
- Show the app/developer name "Fairybread & Fractions".
- Explain the steps to delete in the app (Account → Delete my account).
- Offer a way to request deletion without the app: either a sign-in-and-delete flow on the existing web portal, or a request form or email address that is monitored.
- State exactly which data is deleted and which is retained, with retention periods.

You can host this on the existing web portal (`fairybread` Vite/React project) as a public route.

**Acceptance:**
- [ ] Deleting a test parent from the app removes the auth user, profile, files and personal data, and leaves only the anonymised financial rows.
- [ ] The same email can sign up again afterwards.
- [ ] The public URL loads without login and reads clearly.
- [ ] No code path throws `Not yet implemented`.

### 1.2 Privacy policy: public URL plus in-app access

**Policy:** Every app needs a privacy policy link in the store listing and Data Safety form, plus an in-app link. It must be on an active, public, non-editable web page that covers the data you actually collect. It must be accessible without login.

1. Host the privacy policy as a normal **HTML web page** (not only a PDF stored in a Supabase bucket). The web portal is a good place: `https://<domain>/privacy`. Add `https://<domain>/terms` too.
2. The policy must name: the developer/business and a contact email, each data type collected (see section 3.1), why it is collected, who processes it (Supabase hosting, Firebase Cloud Messaging for push), how long it is kept, how to request deletion (link to 1.1), special handling of children's information (collected from the parent, not the child), and the Australian Privacy Act contact/complaints path if the business is in Australia.
3. In the app:
   - `WelcomeScreen.tsx:92`: turn "Terms" and "Privacy Policy" into tappable links (`Linking.openURL`).
   - Also link them from `SignupScreen`, from `AccountPage` (a "Legal" section with Privacy Policy, Terms, Delete account), and from the Enrolment agreements. Keep the Enrolment document flow as is.
4. Keep the admin-uploaded documents feature, but make sure the public URL always points at the current version.

**Acceptance:** [ ] `https://<domain>/privacy` opens in a normal mobile browser with no login. [ ] The in-app links open it from Welcome, Signup and Account. [ ] The text matches the Data Safety answers.

### 1.3 Permissions: remove what the app does not use

**Policy:** Request only permissions the app needs. Unneeded sensitive permissions trigger Data Safety mismatches and review questions.

Edit `app.config.ts`:

```ts
android: {
  // CAMERA removed: the app only picks from library/files.
  permissions: ['INTERNET', 'ACCESS_NETWORK_STATE', 'POST_NOTIFICATIONS'],
  blockedPermissions: [
    'android.permission.CAMERA',
    'android.permission.RECORD_AUDIO',
    'android.permission.READ_EXTERNAL_STORAGE',
    'android.permission.WRITE_EXTERNAL_STORAGE',
    'android.permission.READ_MEDIA_IMAGES',
    'android.permission.READ_MEDIA_VIDEO',
    'com.google.android.gms.permission.AD_ID',   // app shows no ads
  ],
  allowBackup: false,
  // ...
},
plugins: [
  ['expo-image-picker', {
    photosPermission: 'To attach proof of payment or product photos.',
    cameraPermission: false,        // no in-app camera use
    microphonePermission: false,
  }],
  // ...
]
```

Also remove `NSCameraUsageDescription` from `ios.infoPlist` if the camera is never used, to keep both platforms consistent.

> If the product owner wants a "take a photo of the transfer receipt" feature later, add `launchCameraAsync` and put `CAMERA` back at that time. Do not declare permissions "just in case".

The system photo picker (used by `launchImageLibraryAsync` on Android 13+) needs no `READ_MEDIA_*` permission. Google restricts those permissions for apps that can use the photo picker.

**Acceptance:** after `eas build -p android --profile production`, inspect the merged manifest (`aapt2 dump permissions app.aab`, or the Play Console "Permissions" list). It should contain only INTERNET, ACCESS_NETWORK_STATE, POST_NOTIFICATIONS and any permissions added by Firebase or Expo libraries that are genuinely required (for example `WAKE_LOCK`, `RECEIVE_BOOT_COMPLETED` from FCM). Justify or block any other sensitive one.

### 1.4 Target API level 36, 16 KB page size, release format

**Policy:** Since 31 August 2026, new apps and app updates must target Android 16 (API 36) or higher. Source: https://support.google.com/googleplay/android-developer/answer/11926878

1. In `app.config.ts`, make it explicit:
   ```ts
   ['expo-build-properties', {
     android: { compileSdkVersion: 36, targetSdkVersion: 36, minSdkVersion: 24 },
     ios: { useFrameworks: 'static' },
   }],
   ```
   Keep `minSdkVersion` at whatever Expo SDK 58 requires. Do not set it below the SDK's minimum.
2. Verify the built bundle really targets 36 (`bundletool dump manifest --bundle app.aab | grep targetSdk`).
3. **16 KB memory pages:** apps targeting Android 15+ must support 16 KB page size devices. Check that all native libraries (RN, Hermes, `@react-native-firebase/*`, `expo-*`) ship 16 KB-aligned `.so` files. Run `zipalign -c -P 16 -v 4 app.apk` on a built APK and test on an Android 15+ 16 KB emulator image. Fix by upgrading the offending dependency.
4. **Android 16 large-screen behaviour:** when targeting 36, `orientation: 'portrait'` is ignored on tablets, foldables and resizable windows (width ≥ 600dp). Test the app on a tablet emulator in landscape and split-screen. The easiest safe fix is to reuse the centred max-width column idea (`WebFrame`) on large Android windows: cap content width (about 480 to 600dp) and centre it, so existing phone layouts do not stretch or break.
5. **Edge-to-edge and predictive back** are enforced at API 36. Verify that headers, tab bars and bottom buttons are not hidden behind system bars (use `react-native-safe-area-context` insets everywhere, including modal sheets and the `KeyboardAvoidingView` screens). Verify the system back gesture behaves correctly in stacks and modals.
6. **Release format:** Play requires an Android App Bundle. Make it explicit in `eas.json`:
   ```json
   "production": {
     "autoIncrement": true,
     "android": { "buildType": "app-bundle" },
     "env": { "...": "..." }
   }
   ```
7. Keep **Play App Signing** on (default). Do not lose the EAS upload keystore: run `eas credentials -p android` and download a backup.
8. Add `"submit": { "production": { "android": { "serviceAccountKeyPath": "./play-service-account.json", "track": "internal" } } }` if you want `eas submit`. Add that JSON file to `.gitignore`.

### 1.5 Production environment flags and secrets hygiene

- `eas.json` → `build.production.env.EXPO_PUBLIC_APP_ENV` is `"dev"`. Change it to `"production"` and check that no code path reads this flag to show test banners, dev login, or verbose logging.
- Confirm the Supabase URL and key in the `production` profile point at the **production** project. The publishable anon key is designed to ship in the client, but Row Level Security must be on for every table and every storage bucket. Run the Supabase security advisor and fix any "RLS disabled" or "policy always true" warnings.
- Never ship the service-role key or any secret in `EXPO_PUBLIC_*` variables.
- `google-services.json` and `GoogleService-Info.plist` are committed. They are not secret, but restrict the Firebase/Google API keys by package name and SHA-1/SHA-256 (Play App Signing certificate included) in Google Cloud Console.
- Remove or strip `console.log` calls (11 found) that print user data, tokens or emails, using the Babel `transform-remove-console` plugin for production builds.
- Make sure dev-only screens (`DevLogin`, `Debug*`, `DesignGallery`) are not imported anywhere in the release path. Delete them or gate them behind `__DEV__`. Check `dist-web`, `TASK_3_SUMMARY.md` and `test-utils.js`. They should not ship in the app bundle.

### 1.6 Reviewer access (the app needs login)

Play reviewers cannot get past a login wall without credentials. Rejections for "unable to access app" are common.

1. Create three permanent demo accounts on the production backend: parent (with one child enrolled and sample bookings), teacher, admin. Use **email + password**, not magic link or SMS OTP, so no code needs to be read by the reviewer.
2. Seed realistic, non-personal demo data so every screen is reachable (a current term, a few class slots and sessions, one pending payment, one message thread).
3. Put the credentials and short navigation notes into Play Console → App content → **App access** (the user will do this step, see Section 5).
4. Keep those accounts alive and exempt from any cleanup jobs.
5. Make sure sign-up is not blocked by an invite-only or captcha step the reviewer cannot pass. If staff accounts are invite-only, say so in the notes.

### 1.7 User Generated Content: report and block in messaging

**Policy:** Apps that host user-generated content must have clear terms, an in-app way to report objectionable content or users, and, for 1:1 interactions such as direct messages, an in-app way to block users. Sources: https://support.google.com/googleplay/android-developer/answer/9876937 and https://support.google.com/googleplay/android-developer/answer/12923286

The app is closed (parents talk to their own teacher or the studio), which lowers the risk. But it has free-text 1:1 messaging between different users, so adding these controls is the safe choice and avoids a possible rejection.

1. **Terms:** add a short "Acceptable use" section to the Terms (no abusive, harassing, or unlawful content; studio may remove content and suspend accounts). Link it from signup and from the chat screen.
2. **Report:** in `ChatDetailPage.tsx`, add a long-press action on a message ("Report message") and a header menu ("Report conversation / user"). Show a reason picker (Harassment, Inappropriate content, Spam, Other) and an optional note. Store reports in a new table:
   ```sql
   create table public.content_reports (
     id uuid primary key default gen_random_uuid(),
     reporter_id uuid not null references public.profiles(id) on delete cascade,
     reported_user_id uuid references public.profiles(id) on delete set null,
     message_id uuid,
     conversation_id uuid,
     reason text not null,
     note text,
     status text not null default 'open',   -- open | reviewed | actioned
     created_at timestamptz not null default now()
   );
   alter table public.content_reports enable row level security;
   -- insert: authenticated users may insert rows where reporter_id = auth.uid()
   -- select/update: admins only
   ```
   Add an RPC or direct insert via the data client (`reportContent(...)`), and notify admins (existing notifications table) when a new report arrives.
3. **Block:** for parent↔teacher conversations, add "Block user" in the chat header menu.
   ```sql
   create table public.user_blocks (
     blocker_id uuid not null references public.profiles(id) on delete cascade,
     blocked_id uuid not null references public.profiles(id) on delete cascade,
     created_at timestamptz not null default now(),
     primary key (blocker_id, blocked_id)
   );
   ```
   Enforce it server-side: the message-insert RLS policy or RPC rejects a send when a block exists in either direction, and the blocked party's chat shows "You can no longer message this person". The client must not be the only enforcement. Provide "Unblock" under Account → Blocked users.
   Parent↔studio-staff conversations cannot be blocked by parents because staff must stay reachable. These get the Report action only. Document this decision.
4. **Admin moderation:** add a simple "Reports" list for admins (list, mark reviewed or actioned, and a link to the conversation) under the admin More menu. A support email address in the privacy policy is a minimum fallback.
5. Keep all reports and blocks in the deletion flow of section 1.1 (cascade on delete).

**Acceptance:** [ ] A parent can report a message and a user. [ ] A parent can block a teacher and can no longer send or receive from them. [ ] An admin can see the report. [ ] Server-side policy blocks sends even from a modified client.

---

## P1: Required for a clean submission

### 2.1 Data Safety form content (the agent prepares the answers, the owner enters them)

Create `docs/play-data-safety.md` in the repo with the table below completed and verified against the code. Data Safety must match what the app, its SDKs and the privacy policy actually do.

| Data type (Play category) | Collected? | Shared with 3rd party? | Required/optional | Purpose |
|---|---|---|---|---|
| Name | Yes | No (processors only) | Required | Account, enrolment |
| Email address | Yes | No | Required | Account, communications |
| Phone number | Yes | No | Required (enrolment/emergency contacts) | Contact, safety |
| Address | Yes | No | Required (enrolment) | Enrolment |
| User IDs | Yes | No | Required | Account |
| Photos (payment proof, product photos) | Yes | No | Optional | Payment verification, shop admin |
| Files and docs (proof PDFs) | Yes | No | Optional | Payment verification |
| Messages (in-app messages) | Yes | No | Optional | Parent/teacher communication |
| Purchase history | Yes | No | Required | Bookings, payments, shop orders |
| Health or other sensitive info (child learning concerns) | Yes, review with owner | No | Optional or required | Tailoring teaching. Declare conservatively. |
| Device or other IDs (FCM token) | Yes | Processor: Google (FCM) | Optional (push opt-in) | Notifications |
| App interactions, crash logs, diagnostics | **No**, unless an SDK adds them. Verify. | | | |
| Financial info (card numbers) | **No** (bank transfer only) | | | |
| Location, contacts, audio, video, calendar | **No** | | | |

Answers to give:
- **Data encrypted in transit:** Yes (HTTPS to Supabase).
- **Users can request deletion:** Yes. Provide the URL from 1.1.
- **Data shared:** processors acting on your behalf (Supabase, Google FCM) are normally not "sharing", but state this accurately in the policy.
- **Independent security review:** No.
- Re-check this table whenever a dependency is added. Run `npx expo-doctor` and review `package.json` and the merged manifest for SDKs that collect data (analytics, crash reporting, ads).

### 2.2 Target audience, content rating, ads

- **Target audience and content:** choose **18 and over** (the users are parents and staff). The app stores information about children but children do not use it, and the data is provided by the parent. Do not tick age groups under 13, and avoid child-directed store art or copy that appeals to children. Selecting child age groups would pull the app into the Families Policy and its extra SDK and ads rules. If the owner wants a child-facing mode later, treat that as a separate compliance project.
- **Content rating (IARC questionnaire):** answer honestly: no violence, no sexual content, **users can interact** (messaging), no location sharing, no gambling, purchases are physical goods and real-world services.
- **Ads:** "No, my app does not contain ads".
- **Government/financial/health declarations:** answer "No" unless true. The app is not a financial service and not a health app.

### 2.3 Notification permission UX

`src/app/_providers.tsx` (around line 87) calls `enablePush()`, which shows the Android 13+ system prompt as soon as the state is `default`. Better practice, and less likely to be denied permanently:
1. Do not prompt on first launch or before login.
2. After login, show an in-app pre-prompt screen ("Get reminders for classes, payments and messages") with "Enable" and "Not now".
3. Call the system prompt only after "Enable". If the user declines, do not re-prompt every launch. Provide a toggle in Account → Notifications.
4. Create the Android notification channel explicitly before prompting.

### 2.4 Payments policy check (no Play Billing needed, keep it that way)

Play Billing is required for digital goods inside the app. The app sells real-world classes and physical shop items, paid by bank transfer, which is outside that requirement. To stay compliant:
- Do not add paid digital content, subscriptions, or unlockable app features that are paid for outside Play.
- Do not describe the app as selling digital services in the listing.
- Do not collect card numbers in-app. If a card processor is added later, use its hosted SDK and update Data Safety.
- Bank details shown for transfers should be accurate and come only from admin settings.

### 2.5 Store listing and assets (the agent drafts text, the owner uploads)

Create `docs/play-store-listing.md` with:
- **App name** (30 chars max): `Fairybread & Fractions`.
- **Short description** (80 chars max) and **full description** (4000 max). Describe real features only: book classes, manage children and enrolments, assessments, reports, messaging, shop. No unverifiable claims, no "#1", no price or promo text in the title, no emoji spam, no keyword stuffing.
- **Graphics:** app icon 512×512 PNG (32-bit, ≤1 MB), feature graphic 1024×500, at least 2 phone screenshots (aim for 4 to 8; 16:9 or 9:16 sides between 320 and 3840px). Generate screenshots from a release build with demo data and no real personal data. Optional 7-inch and 10-inch tablet screenshots, since the app is usable on tablets.
- **Contact details:** support email, website, privacy policy URL, account-deletion URL.
- **Category:** Education (or Parenting). Pick one and keep the description consistent with it.

### 2.6 Quality and stability bar

Play evaluates crashes and ANRs and shows a pre-launch report.
- Fix any crash on cold start, offline start, expired session, denied notification permission, and picker cancellation.
- Make network error states visible instead of infinite spinners.
- Run through every role (parent, teacher, admin) on a physical Android device, small screen (360×640dp) and a tablet emulator.
- Verify deep links (`fairybread://` scheme) do not crash on malformed URLs (`linking.ts`, `routeFromActionUrl`).
- Verify the splash screen and adaptive icon render correctly (icon foreground inside the safe zone).

---

## P2: Hardening (recommended)

- **Re-auth for sensitive actions:** require the password again before account deletion and before changing email.
- **Session security:** tokens are stored through `expo-secure-store`. Keep that. Do not add `AsyncStorage` for tokens.
- **Rate limiting and abuse:** add Supabase rate limits on sign-up, password reset and message sending.
- **Retention job:** scheduled function that purges soft-deleted data and old notifications according to the privacy policy.
- **Logging:** make sure server logs (Edge Functions) do not store message bodies or proof file contents.
- **Accessibility:** add `accessibilityLabel` on icon-only buttons, a minimum 48dp touch target, and sufficient contrast. This does not block approval but is reviewed in pre-launch reports.
- **Localisation:** the app uses AU spelling and AUD. Set the default listing language to English (Australia), and add the countries you serve.

---

## 5. Human-only tasks (Play Console, the owner must do these)

The agent cannot do these. Present this list to the owner when the code work is complete.

1. **Account type and testing gate.** If the Play developer account is a *personal* account created after 13 Nov 2023, Google requires a **closed test with at least 12 testers opted in continuously for 14 days** before you can apply for production access. Organization accounts and older personal accounts are exempt. Source: https://support.google.com/googleplay/android-developer/answer/14151465. If this applies: upload the release to a **closed testing** track (internal and open testing do not count), recruit 15 to 20 testers with Google accounts as a buffer, keep them opted in, ship at least one update during the window, then apply for production. Plan about three weeks from first upload to public release.
2. **Verify developer identity** in Play Console (and the organization details and D-U-N-S number if using an organization account).
3. **App content declarations:** Privacy policy URL, **App access** (paste the demo credentials from 1.6), Ads (none), Content rating (IARC questionnaire), **Target audience** (18+), Data safety form (from `docs/play-data-safety.md`, include the account-deletion URL), News app (no), COVID-19 (no), Government (no), Financial features (none).
4. **Store listing:** upload the assets and text from 2.5.
5. **Create the app,** enrol in **Play App Signing**, upload the first `.aab` to Internal testing, then to Closed testing.
6. **Pre-launch report:** review the automated crash and accessibility results and fix issues.
7. **Release notes** for each version. Increment `versionCode` (EAS `autoIncrement` handles this) for every upload.
8. **Production staged rollout:** start at 10 to 20% and watch Android vitals (crash rate, ANR rate) for a few days before 100%.

---

## 6. Definition of done

- [ ] 1.1 Account deletion works in-app, and the public deletion URL is live
- [ ] 1.2 Privacy policy and terms are public HTML pages, linked in-app from Welcome, Signup and Account
- [ ] 1.3 Unneeded permissions are removed and the merged manifest has been checked
- [ ] 1.4 The build targets API 36, is an AAB, passes the 16 KB alignment check, and was tested on tablet, edge-to-edge and back gesture
- [ ] 1.5 Production env flag fixed, RLS verified, dev screens removed or gated, logs stripped
- [ ] 1.6 Demo accounts and data created, credentials documented
- [ ] 1.7 Report and block implemented and enforced server-side, admin can review reports
- [ ] 2.1 `docs/play-data-safety.md` written and consistent with the privacy policy
- [ ] 2.2 to 2.6 completed or consciously deferred with a note
- [ ] A release build passed a full manual run-through as parent, teacher and admin on a physical Android device
- [ ] Section 5 list handed to the owner

## 7. Open questions to confirm with the owner before coding

1. Is the Play developer account personal (created after 13 Nov 2023) or an organization? This decides the 14-day closed-test gate.
2. Retention rules for payment records: how many years, and what must remain identifiable?
3. Should parents be allowed to delete their account while they still have a pending payment or active bookings, or must an admin settle it first?
4. Which domain will host `/privacy`, `/terms` and `/delete-account`?
5. Is the learning-concerns field about children treated as sensitive health-type information by the studio's own policy? (This affects the Data Safety wording.)
6. Is a studio support email address available to publish in the policy and the store listing?
