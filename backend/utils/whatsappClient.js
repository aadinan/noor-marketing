/**
 * WhatsApp Cloud API delivery client with safe wa.me deep-link fallback.
 * Reads WHATSAPP_ACCESS_TOKEN and WHATSAPP_PHONE_NUMBER_ID strictly from process.env.
 */

function normalizePhoneNumber(rawPhone, defaultCountryCode = '91') {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length === 10) return `${defaultCountryCode}${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) return `${defaultCountryCode}${digits.slice(1)}`;
  return digits;
}

function buildWhatsAppDeepLink(rawPhone, message) {
  const phone = normalizePhoneNumber(rawPhone);
  const encoded = encodeURIComponent(String(message || ''));
  return phone ? `https://wa.me/${phone}?text=${encoded}` : `https://wa.me/?text=${encoded}`;
}

/**
 * Sends a text message via Meta WhatsApp Cloud API when credentials are configured.
 * Falls back gracefully with a wa.me deep link when env vars are absent.
 */
async function sendWhatsAppTextMessage({ to, message, fetchImpl = global.fetch }) {
  const phone = normalizePhoneNumber(to);
  const fallbackUrl = buildWhatsAppDeepLink(phone, message);

  if (!phone) {
    return {
      sent: false,
      configured: false,
      provider: 'none',
      reason: 'Missing valid recipient phone number',
      fallbackUrl,
    };
  }

  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;

  if (!accessToken || !phoneNumberId) {
    return {
      sent: false,
      configured: false,
      provider: 'wa.me-fallback',
      to: phone,
      reason: 'WhatsApp Cloud API credentials not configured; use direct WhatsApp link.',
      fallbackUrl,
    };
  }

  const apiVersion = process.env.WHATSAPP_API_VERSION || 'v20.0';
  const endpoint = `https://graph.facebook.com/${apiVersion}/${encodeURIComponent(phoneNumberId)}/messages`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);

  try {
    const response = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        to: phone,
        type: 'text',
        text: { body: String(message || '').slice(0, 4096) },
      }),
      signal: controller.signal,
    });

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      return {
        sent: false,
        configured: true,
        provider: 'whatsapp-cloud-api',
        to: phone,
        statusCode: response.status,
        reason: payload?.error?.message || `WhatsApp API error (${response.status})`,
        fallbackUrl,
      };
    }

    return {
      sent: true,
      configured: true,
      provider: 'whatsapp-cloud-api',
      to: phone,
      messageId: payload?.messages?.[0]?.id || null,
      fallbackUrl,
    };
  } catch (err) {
    return {
      sent: false,
      configured: true,
      provider: 'whatsapp-cloud-api',
      to: phone,
      reason: err.name === 'AbortError' ? 'WhatsApp Cloud API request timed out' : err.message,
      fallbackUrl,
    };
  } finally {
    clearTimeout(timeout);
  }
}

module.exports = {
  normalizePhoneNumber,
  buildWhatsAppDeepLink,
  sendWhatsAppTextMessage,
};
