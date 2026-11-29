# Dev3Pack Global Hackathon submission

Answers for the Dev3Pack Global Hackathon submission form, in form order.

## Step 1: Project details

**Project name:** Thetis

**One-liner (120 character limit; the 93-character version entered on the form):** Every handover signed, every registered pledge checked: custody of export minerals on Solana.

**Category:** RWA

**Hub:** Dev3pack Build Station (Parkwood, Johannesburg)

**Smart contract address (devnet):** jGJpdjtoDUtXMjvc4UaEi1mBeFZKqVfe9jL8ireHMs3

**Tracks ticked:** Best App Overall on Solana; Best Solana app built with ElevenLabs; Best Solana app using Supabase. (Best Seeker Mobile App left unticked until the dApp Store submission has gone in.)

**Vibecoded with NoahAI:** No

**When did you build this project:** I built this project before the hackathon and added features during it.

**Description (293 of 300 words):**

Lenders do finance goods in transit, but keep that share small because of diversion, carrier liens and jurisdiction risk (Mayer Brown, 2023). Chrome ore travelling from a stockyard to a port passes through an exporter, a custodian, a haulier and a terminal that do not report to each other. A lender cannot easily see who holds the ore or whether the same tonnes were pledged elsewhere.

Thetis is a shared record of that journey on Solana. A custodian records a lot and signs it onto the chain. A lender locks it as collateral and records an advance. Every handover is signed by both the party giving and the party receiving, each on their own phone, and the program verifies both signatures in one transaction. A buyer's release happens only after the lender confirms payment, and the debt falls with it.

The program refuses what should not happen. A second lender asking to pledge units that are already pledged is refused. A driver whose wallet holds no authority for the receiving organisation cannot take a handover. The same intake ticket cannot issue a second lot. These are checks in the program, not in the app.

How it works: an Anchor program (39 instructions) on devnet; a Next.js web app for the exporter, lenders and buyer; an Android field app with Mobile Wallet Adapter for the yard, the driver and the terminal; a fee sponsor so field staff need no SOL; an indexer that writes every instruction and event into Supabase; and ElevenLabs voice navigation in both apps.

Limits: devnet only. Every organisation, quantity and amount is synthetic. Settlement is a lender-attested test bank confirmation and no money moves. Thetis checks only pledges registered in Thetis. There is no audit and no customer validation yet.

**Tech stack:** Rust, Anchor, TypeScript, React, Next.js, Tailwind CSS, Supabase, Other

## Track integrations

### Best App Overall on Solana

**Describe your integration:**

> Thetis is an Anchor program (Rust, 39 instructions) deployed on devnet. It holds the record of each mineral lot: who holds it, what is pledged against it, and every handover on the way to port. Each party signs a readable intent message and the program verifies the Ed25519 signatures itself, two for a handover, in one transaction. The program refuses a second pledge on units already pledged, a handover by a wallet with no authority, and a second lot from the same intake ticket. A fee sponsor pays every user transaction, so field staff need no SOL. The web app signs through Wallet Standard and the Android app through Mobile Wallet Adapter; a relay builds v0 transactions with an address lookup table using @solana/kit. An indexer follows every instruction and event into the read model the apps display.

**Code snippet / GitHub link:** https://github.com/Katlego-tech/Thetis/blob/main/programs/thetis/src/lib.rs

### Best Solana app built with ElevenLabs

**Describe your integration:**

> Voice navigation in both apps, through one private ElevenLabs conversational agent defined as code. A signed-in user presses Talk and says, for example, "Open lot CR-0001". The agent has two client tools: one opens a Thetis screen, the other reads a lot's evidence, and it returns only what that user's own access rules allow. The server issues a short-lived conversation token, so the API key never reaches a browser or phone. The web app uses @elevenlabs/react and the Android app uses @elevenlabs/react-native. The agent is instructed to report only what a tool returned and never to state chain state it was not given, and a typed fallback always sits beside the voice control.

**Code snippet / GitHub link:** https://github.com/Katlego-tech/Thetis/blob/main/services/api/src/voice/agent.ts

### Best Solana app using Supabase

**Describe your integration:**

> Supabase is the whole off-chain data layer. Auth: invitation-only accounts with emailed one-time codes. Postgres with row-level security: every table is scoped by organisation membership, and a wallet is linked to a user only after it signs a one-time challenge. Storage: evidence originals are private and write-once, and only the server sets their fingerprint. The indexer writes every on-chain instruction and event into Postgres tables that the web and Android apps read under the caller's own access rules. 21 migrations and 493 pgTAP assertions, run in CI on every pull request, prove the access rules.

**Code snippet / GitHub link:** https://github.com/Katlego-tech/Thetis/tree/main/supabase

## Links and video

**Repository:** https://github.com/Katlego-tech/Thetis

**Live demo:** https://d1fqkhr51cjgqp.cloudfront.net/run (public, read only: every transaction of devnet run `fiat-demo-run-04`, each linked to the Solana explorer)

**Demo video:** https://youtu.be/FxBp6KMzlnQ (public, 2:36)

## Still to fill in

- Images step: screenshots; not drafted.
- Team members: owner to enter.
- Any further fields after the Images step: not seen or drafted.
- Seeker Mobile App track: leave unticked. No Android build is offered for download, because no API or fee sponsor is hosted.

## Claims to recheck

A live run on 29 Nov confirmed on devnet only: lot issue, lender valuation, pledge, advance, a second lender's pledge refused (InsufficientAvailable), release with payment confirmation and buyer purchase, and a repeated weighbridge ticket refused (Anchor0). The following claim three refusals (second pledge refused, handover by a wallet with no authority refused, second lot from the same intake ticket refused); the middle one was not confirmed in that run, and the repeated-ticket refusal was confirmed through the weighbridge ticket path.

- **Description**, paragraph 3 ("The program refuses what should not happen..."): three refusals claimed.
- **Best App Overall on Solana, Describe your integration**: the same three refusals claimed.
- **Description**, paragraph 2: "Every handover is signed by both the party giving and the party receiving, each on their own phone..." describes handovers; the live run did not confirm custody handovers end to end on devnet.

## Wording to use until a devnet run includes a handover

Description, paragraph 2: replace the sentence that begins "Every handover is signed by both..." with:

> The program requires every handover to be signed by both the party giving and the party receiving, and verifies both signatures in one transaction; the phone app has the screens for it.

Reason: this states what the program enforces (its tests prove it) without implying that a handover has been carried out on devnet. The original sentence can go back once a devnet run includes a handover.

Description, paragraph 3 and the Best App Overall text can stay as written: they say what the program refuses, which the program's tests prove. Do not add that all three refusals were shown on devnet; the 29 Nov run showed two (the second pledge and the repeated intake ticket).
