# Chikitsa Template Agent 0.1.0: test guide

The app turns a hospital's sample bill into a native Chikitsa PDF template in the same format.
After the template is saved, Chikitsa prints every real bill in that format.

Testing happens in two stages:

1. **On your PC, today:** the app with ChatGPT (GPT Astra) and a built-in Chikitsa simulation or a mock Chikitsa website.
2. **Later, against a real Chikitsa test facility:** this needs the frontend bridge patch deployed first (see the last section).

## 1. Install

1. Unzip `Chikitsa-Template-Agent-0.1.0-portable.zip` to a folder, for example `C:\Chikitsa Template Agent`.
2. Run `Chikitsa Template Agent.exe`.
   - The build is not code-signed yet. If Windows SmartScreen appears, choose **More info → Run anyway**.
3. Requirements:
   - Windows 10 or 11 (64-bit).
   - Microsoft Edge. Windows already has it; the Chikitsa window and the test prints use it.

App data is stored in `%LOCALAPPDATA%\VigorusAI\ChikitsaTemplateAgent`. Delete that folder to start fresh.

## 2. Connect ChatGPT (GPT Astra)

The app uses your own ChatGPT subscription through OpenAI's official Codex CLI. No API key is needed or stored.

1. Install the ChatGPT connector once:
   - Install **Node.js LTS** from https://nodejs.org.
   - Open PowerShell and run: `npm install -g @openai/codex`
2. In the app, open **Settings** (gear icon, top right), then set **AI planning → ChatGPT**.
3. Press **Sign in**. A window opens; choose **Sign in with ChatGPT** and finish in the browser.
4. Back in the app, press **Check**. It should show **Signed in**.
5. **Model:** keep **Auto · newest Astra**. Below the model list, the app shows which Astra models your account has.
   - If the account has no Astra, it uses the best available model and says so.

## 3. Test with the built-in simulation (no Chikitsa account needed)

Settings: **Chikitsa → Built-in simulation**.

1. **New template**, then choose a facility, the document type (e.g. *Invoice / Bill*) and **Update** an existing template (e.g. *OPD Bill*) or **Create** a new one. Press **Continue**.
2. **Sample & details:**
   - Upload the hospital's sample bill (PDF or image, click or drag and drop).
   - For text PDFs, the app pre-covers patient values next to labels such as Patient Name, UHID, Mobile and Bill No.
   - **Check the covers.** Drag to add more; use undo to remove. Then press **Apply cover**, tick **No patient data visible** and press **Approve**.
     Only this covered image is sent to ChatGPT.
   - **Header.** Choose one:
     - **Letterhead:** hospital name, address, phone and logo are filled from Chikitsa. All fields can be edited, and **Reset to Chikitsa** restores them.
     - **Copy from sample:** the sample's own header is copied pixel for pixel. Header height is detected from the sample and can be adjusted.
     - **Chikitsa header:** Chikitsa's built-in header.
   - **Paper:** detected from the PDF sample and marked "detected".
3. **Create plan.** ChatGPT reads the sample and plans the template.
   - Confirm the money fields (net, paid, balance…).
   - These confirmations are remembered for the facility and come pre-ticked next time.
4. **Preview:**
   - The app prints 3 test bills with invented data: a short bill, another bill, and a long bill.
   - ChatGPT then compares the print with the sample and corrects the plan. This runs up to 2 rounds, and a round that makes the checks worse is undone.
   - Compare **Sample** and **Bill A** side by side. The open-in-new-window icon (**Open PDF**) shows the exact print.
5. **Approve → Save to Chikitsa.** The app saves once, reads the saved template back and verifies it.
   - **Roll back** restores the previous version.

Note: the built-in simulation prints locally. It does not split long bills across pages, so "Long bill" checks show as warnings there. Real Chikitsa prints are paginated.

## 4. Test the Chikitsa login window (mock website)

Settings: **Chikitsa → Chikitsa website**. Choose **Sunrise Multispeciality Hospital · mock site**.

1. Press **Connect**. A separate Chikitsa window opens with the app's own profile; your browser is not used.
2. Sign in with **tester / Test@1234**, then enter the 6-digit MFA code shown on the page.
3. The app shows **Signed in as Test Operator · Sunrise…** and reads the facility, its details and its templates from the site.
4. Run the same flow as in section 3.

The app never sees the password or the MFA code. It works only through the signed-in page.

## 5. Real Chikitsa: development and live hospitals

Before this works, the frontend team must deploy the bridge (`template-agent-bridge.patch`) to that server with `NEXT_PUBLIC_TEMPLATE_AGENT_BRIDGE=true`. Without it, the app signs in but shows "bridge not enabled".

1. In the app: **Settings → Chikitsa website → Add site**. Enter the facility's address (one subdomain per facility) and choose its type:
   - **Development / Staging** for test servers.
   - **Production (live hospital)** for a real hospital. Tick the live-hospital confirmation to add it. Live sites show a red **LIVE** tag.
2. Press **Connect** and sign in (password + MFA). The user needs PDF Templates view/create/update/status rights.
3. Run the same flow as in section 3. On a live hospital, the Approve step shows a red banner and asks for a second confirmation. The button reads **Save to live hospital**.
4. **Roll back** restores the previous template if anything looks wrong on real bills.

Test on a development site first, then on one live hospital with a template that is easy to check (e.g. an OPD bill), and print one real bill right after saving.

## What to report

For each sample you try, send:

- the sample (or a description, if it has real patient data);
- screenshots of the **Preview** step (sample vs Bill A) and the **score**;
- anything that does not match: field order, columns, totals, fonts, header, paper;
- any error message, and whether ChatGPT used Astra (Settings shows the model).

The activity log under each step (**Activity**) helps us trace problems.
