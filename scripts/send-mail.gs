// Google Apps Script that sends bestbuds' emails from the account it lives in.
// Deployed as a web app: execute as me, access for anyone. It can only send mail,
// and only for callers with the key whose SHA-256 is below. See the README.
const KEY_HASH = 'PASTE_MAIL_KEY_HASH'

function doPost(e) {
  try {
    const mail = JSON.parse(e.postData.contents)
    if (sha256(String(mail.key)) !== KEY_HASH) return reply({ ok: false, error: 'Not allowed' })
    if (typeof mail.to !== 'string' || /[,;\s]/.test(mail.to)) {
      return reply({ ok: false, error: 'One recipient at a time' })
    }
    MailApp.sendEmail({
      to: mail.to,
      subject: String(mail.subject),
      body: String(mail.text),
      htmlBody: String(mail.html),
      name: 'bestbuds',
    })
    return reply({ ok: true })
  } catch (error) {
    return reply({ ok: false, error: error.name })
  }
}

function sha256(text) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8)
    .map((byte) => ((byte + 256) % 256).toString(16).padStart(2, '0'))
    .join('')
}

function reply(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(
    ContentService.MimeType.JSON,
  )
}
