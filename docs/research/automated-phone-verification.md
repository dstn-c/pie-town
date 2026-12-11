# Research: Automated Phone Verification of POI Opening Hours

Researched 2026-12-10. This is a feasibility, technical, legal, and community-impact evaluation of using AI voice agents to call resupply stops (especially small, remote stores where a person answers) and verify or collect opening hours. No code changes or architecture commitments are made here.

---

## 1. Current State in Pie Town

Today, Pie Town collects and updates hours through:
- **OpenStreetMap extracts** (`opening_hours` tags in `tools/prep/`).
- **Phone-verification checklists** exported by `tools/prep` (`out/<route-id>.calls.csv`, tracking `food`, `lodging`, and `bike` POIs missing hours).
- **Riders & moderators** submitting fixes on `/my/` and `/admin/`, validated strictly against `opening_hours.js` (`server/src/hours.ts` via `checkHours`) and applied through `server/src/stop-edit.ts` with `hoursSource` attribution (`phone_call`, `community_sheet`, `rider_report`, `osm`).

The question is whether an automated AI caller could replace or assist the manual phone-calling step for remote stops that lack an automated IVR menu.

---

## 2. How Automated AI Calling Works Today

### Platforms & Stack Options
1. **Turnkey Voice Agent Platforms**:
   - **Vapi** (~$0.05/min orchestration fee + bring-your-own STT/LLM/TTS/telephony keys; typical loaded cost ~$0.10–$0.20/min; ~550–900 ms real-world turn latency).
   - **Retell AI** (~$0.07–$0.31/min all-in depending on LLM/voice + ~$0.015/min telephony; ~580–780 ms latency).
   - **Bland AI** (~$0.11–$0.14/min bundled model/STT/TTS + telephony; built around high-volume outbound call flows).
   - **ElevenLabs Agents** (~$0.08/min speech engine + LLM/telephony costs).
2. **DIY Stack**:
   - **Twilio Programmable Voice** (or **LiveKit Agents**) + streaming STT (**Deepgram**) + fast LLM (with structured JSON tool calling) + low-latency TTS (**Cartesia** / **ElevenLabs**), or **OpenAI Realtime API** over SIP/WebRTC.

### Cost Estimate for a Route Like Tour Divide
In `docs/PLAN.md` (§8, 2026-12-09), the first full Tour Divide run had **739** food/lodging/bike POIs missing hours (and ~1,000+ POIs total).
- At ~$0.12–$0.25 per completed 1–2 minute call (plus short-duration attempts for voicemails/no-answers):
  - Calling ~750 POIs once (assuming ~1.5–2 attempts per store) would cost roughly **$150–$350** in variable telecom/AI usage.
- Cost is therefore **not** the primary blocker—**accuracy, small-business goodwill, and legal compliance** are.

### Extraction Pipeline (How It Would Feed Pie Town)
If ever built, an automated call flow would need:
1. **Pre-call scheduling**: Only call during reasonable local business hours (`poi.tz`, e.g., mid-morning `10:00–11:30` or mid-afternoon `14:00–16:00`), avoiding meal rushes and weekends for offices.
2. **Voicemail / Answering Machine Detection (AMD)**: Many rural stores let the phone ring to an answering machine that *reads their hours aloud* (`"Thanks for calling the Mercantile, we are open Thursday through Sunday 8 to 4..."`). Capturing and transcribing voicemail greetings yields hours without interrupting staff.
3. **Structured Extraction + Validation**: An LLM converts the conversation transcript into candidate fields (`hours`, `notes`, `seasonal`, `cashOnly`, `closed`) and immediately runs Pie Town's `checkHours()` (`opening_hours.js` strict parser). Anything ambiguous (e.g., *"open till dark"*) must go to `notes` or human review—never blindly into `hours`.

---

## 3. Practical Challenges with Remote & Small-Town Stores

1. **High hang-up / spam-rejection rate**:
   - Small-town clerks and store owners frequently hang up on synthetic voices, 600–900 ms conversational pauses, or unfamiliar out-of-area numbers (especially if flagged `"Spam Likely"` by carriers).
   - Google Duplex received documented backlash from small businesses for calling during busy shifts and occasionally mishearing rushed staff answers, causing wrong hours to overwrite official listings.
2. **Ambiguous, conditional, or seasonal answers**:
   - Rural general stores, cafes, and ranger stations often give answers like *"We close at 5 unless folks are still eating"*, *"Open Memorial Day to Labor Day"*, or *"Usually 8 to 6, closed some Wednesdays"*. Translating nuance into strict OSM `opening_hours` syntax without hallucinating precision is error-prone.
3. **Community goodwill**:
   - Pie Town serves a tight-knit bikepacking ecosystem where small-town cafes and stores (like Pie-O-Neer in Pie Town, NM) are cherished stops. Repeated or awkward bot calls risk irritating the exact business owners cyclists rely on.

---

## 4. Legal, Regulatory & Licensing Constraints

### 1. FCC / TCPA Rules on AI Voices (United States)
- **AI voices = artificial voices**: In February 2024 (**FCC 24-17, CG Docket No. 23-362**), the FCC unanimously ruled that AI-generated voices (including conversational AI) are `"artificial or prerecorded voices"` under the **Telephone Consumer Protection Act (TCPA)**.
- **Wireless vs. landline trap**: While informational (non-telemarketing) calls to *business landlines* carry different consent rules than marketing calls, many rural stores, ranches, campgrounds, and bike mechanics list **personal mobile numbers** in OpenStreetMap `phone` tags. Under the TCPA, calling a **wireless number** with an artificial/prerecorded voice generally requires **prior express consent**—with statutory damages of **$500–$1,500 per call**.
- **Required disclosures & opt-out**: Calls must identify the calling entity and callback number clearly at the start of the call and honor opt-outs immediately and permanently.

### 2. Call Recording & Transcript Consent (US & Canada)
Routes like the Tour Divide cross multiple jurisdictions with conflicting recording laws:
- **Montana**: **All-party (two-party) consent** state—recording or logging audio without every participant's consent risks civil/criminal liability.
- **Colorado & New Mexico**: One-party consent states (though interstate calls generally follow the stricter state's rule).
- **Alberta & British Columbia (Canada)**: Federal Criminal Code allows one-party consent for individuals, *but* provincial privacy laws (**PIPA** in both Alberta and BC) require organizations/businesses to disclose recording upfront and allow opt-out.
- **Implication**: Upfront audio disclosure (*"This automated call is from Pie Town and may be recorded..."*) is safest legally if any audio/transcript is retained, though it further lowers human answer/completion rates.

### 3. Carrier Authentication (STIR/SHAKEN)
- Outbound VoIP numbers require proper registration (e.g., Twilio Trust Hub / STIR-SHAKEN A-attestation, CNAM caller ID) or carriers will block or label calls as `"Spam Likely"`.

### 4. OpenStreetMap & Google Places / ODbL Boundaries
- **Do not auto-push to OpenStreetMap**: OSM's *Automated Edits Code of Conduct* prohibits mass automated edits without community approval; AI-derived hours pushed straight to OSM would likely be reverted.
- **Do not pull hours from Google Places/Maps**: Scraping or importing Google's Duplex-verified hours violates Google's Terms of Service and introduces **ODbL** license-contamination risk.
- **Pie Town's own store (`D1 stops`)**: Keeping phone-verified edits inside Pie Town's D1 database (as Pie Town already does for `/my/` fixes) avoids OSM automated-edit issues and keeps ODbL attribution clean, provided the data comes from direct interaction rather than proprietary map scraping.

---

## 5. Safer, Higher-ROI Alternatives & Hybrid Options

Before building autonomous outbound calling, consider these progressive steps:

1. **Check public store websites first (zero phone interruption)**:
   - `tools/prep/src/build.ts` already extracts `website` / `contact:website` into `PoiExtra`. Fetching and parsing public store websites (respecting `robots.txt` and ToS) can surface posted hours for cafes, bike shops, and motels without calling anyone.
2. **Voicemail / IVR capture or "Human-Initiated, AI-Assisted"**:
   - Instead of fully autonomous bots cold-calling humans, use:
     - **Community "call-ahead" drives** (e.g., Discord + `/my/` checklist), where a real cyclist has a friendly 30-second chat with the shop owner and enters the fix once.
     - **Optional in-app/admin Click-to-Call transcription**: A volunteer places the call or triggers a single supervised call, and an LLM formats the spoken hours into validated `opening_hours` syntax (`checkHours()`) pre-filled for one-click submission.
3. **If ever piloting autonomous AI calling (strict guardrails)**:
   - **Never auto-publish**: Route all AI-extracted hours into the `/admin/` suggestion queue (`hoursSource` distinct from human `phone_call`, e.g., `ai_call`) requiring moderator approval before going live.
   - **Landline-only / carrier-lookup filter**: Run a line-type lookup (Twilio Lookup) before dialing and skip wireless/VoIP personal numbers unless express consent exists to avoid TCPA wireless risk.
   - **Strict frequency & opt-out**: At most 1 attempt per season per store (or only on high-priority routes right before a race), immediate permanent do-not-call list in D1 on any verbal refusal (`"stop calling"`), upfront disclosure of who is calling and why, and no raw audio retention in all-party consent states.

---

## 6. Sources

- FCC Declaratory Ruling on AI-generated voices under TCPA (Feb 2024, `FCC 24-17`, CG Docket No. 23-362): https://www.fcc.gov/document/fcc-confirms-tcpa-applies-ai-technologies-generate-human-voices
- OpenStreetMap Automated Edits Code of Conduct: https://wiki.openstreetmap.org/wiki/Automated_Edits_code_of_conduct
- OpenStreetMap ODbL Legal FAQ: https://osmfoundation.org/wiki/Licence/Licence_and_Legal_FAQ
- Google Duplex / Business verification disclosure & opt-out overview: https://research.google/blog/duplex-a-system-for-accomplishing-real-world-tasks-over-the-phone/ and Google Business Profile call settings
- Voice AI platform pricing/latency references: Vapi, Retell AI, Bland AI, ElevenLabs Agents, Twilio Programmable Voice / Lookup
- US & Canadian call recording laws (Montana all-party consent; Colorado/New Mexico one-party; Alberta & BC PIPA business disclosure rules)
