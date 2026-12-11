FreedomFi ...

A simple, responsive financial awareness web application designed to promote financial freedom through structured budgeting principles like the 50/30/20 rule.

Live Demo:

https://georginamoraa.github.io/FreedomFi/

⸻

Overview

FreedomFi is a static web application that helps users understand and apply smart budgeting strategies to achieve financial stability and independence.

The platform focuses on:
	•	Financial discipline
	•	Budget allocation
	•	Awareness of spending habits

⸻

Features
	•	Budgeting Guidance
Learn how to allocate income using proven financial rules (e.g., 50/30/20).
	•	Financial Awareness
Encourages smarter decision-making around spending and saving.
	•	Responsive Design
Works seamlessly across mobile, tablet, and desktop devices.
	•	Lightweight & Fast
Built with pure HTML, CSS, and JavaScript — no heavy frameworks. Optional Supabase backend for accounts, sync and automatic SMS import.

⸻

Tech Stack
	•	HTML5 – Structure
	•	CSS3 – Styling and layout
	•	JavaScript – Interactivity

⸻

Deployment

This project is deployed using GitHub Pages, making it easily accessible online.

⸻

Automatic Transaction Import

FreedomFi can record M-Pesa and bank transactions automatically. Each user forwards their transaction SMS to a private link, and new transactions appear on their dashboard within seconds, on every device they sign in on.

This needs a free Supabase project. Without one, FreedomFi keeps working as before and stores data only on the current device.

How it works
	•	Users sign in with email and password. Their data is stored in Supabase and kept in sync across devices.
	•	Each user gets a private forwarding link (Settings > Automatic SMS Import).
	•	Their phone forwards M-Pesa and bank SMS to that link: iPhone through a Shortcuts automation, Android through the free SMS to URL Forwarder app.
	•	The ingest-sms function reads the amount, direction, payee, date and reference, chooses a category, skips duplicates and saves the transaction. The original message text is not stored.

One-time setup
	1.	Create a free project at https://supabase.com.
	2.	In the dashboard, open SQL Editor, paste the contents of supabase/migrations/20261211000000_init.sql and run it.
	3.	Install the Supabase CLI (https://supabase.com/docs/guides/cli), then from this folder run:

supabase login
supabase link --project-ref YOUR_PROJECT_REF
supabase functions deploy ingest-sms --no-verify-jwt

	4.	Under Authentication > URL Configuration, set the Site URL to https://georginamoraa.github.io/FreedomFi/
	5.	Under Project Settings > API, copy the Project URL and the anon (public) key, also called the publishable key. Paste them into SUPABASE_URL and SUPABASE_ANON_KEY near the top of the script in index.html. These values are safe to publish; access is protected by row-level security.
	6.	Commit and push. GitHub Pages redeploys the site.

Phone setup (each user, once)

The steps are also shown in the app under Settings > Automatic SMS Import.

	•	iPhone: in Shortcuts, create a Message automation for sender MPESA (and each bank), choose Run Immediately, and add Get Contents of URL with the forwarding link, method POST, JSON body with a text field set to the message content.
	•	Android: install SMS to URL Forwarder from F-Droid (https://f-droid.org/packages/tech.bogomolov.incomingsmsgateway/), add a rule for sender MPESA (and each bank) with the forwarding link as the URL, and keep the default JSON template.

Forward only M-Pesa and bank senders so personal messages never leave the phone.

Project layout
	•	index.html – the web app
	•	supabase/functions/_shared/transaction-parser.js – message parser shared by the web app and the server
	•	supabase/functions/ingest-sms – receives forwarded SMS
	•	supabase/migrations – database tables and security rules
