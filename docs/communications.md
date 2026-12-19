# Communications hub

Menu: Commercial > Communications. Send email, SMS and WhatsApp, keep templates, run campaigns, see the history.

## What the server needs (one time)
Email works once these settings exist in the API's environment file: SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS,
SMTP_FROM_ADDRESS, SMTP_FROM_NAME. Use the mailbox of the company's own email provider (Google Workspace, Zoho, etc.)
and an app password, never the personal login. SMS needs the TWILIO_* settings, WhatsApp needs WHATSAPP_API_URL,
WHATSAPP_API_TOKEN and WHATSAPP_FROM_NUMBER. A channel with no settings shows "not set up" and nothing is sent.

## Good practice
- Send from an address on the company's own domain; ask the host to add SPF and DKIM records so mail is not marked as spam.
- Campaigns only go to customers who have an email or phone on file; the screen shows the count before you send.
- Every message, including failures with the reason, is kept in History and cannot be edited.
