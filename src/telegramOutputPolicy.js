// Current user request only. Never infer permission from saved history or file content.
export function telegramOutputPolicy(request){
 const text=String(request||'').trim();
 const noPdf=/\b(?:no\s+pdfs?|without\s+(?:a\s+)?pdf|(?:do\s+not|don't|dont|never)\s+(?:\w+\s+){0,3}(?:create|make|generate|send|attach|export)\b)/i.test(text);
 const pdf=/\bpdfs?\b/i.test(text)&&!noPdf&&(
  /^(?:please\s+)?(?:can you\s+|could you\s+)?(?:create|make|generate|prepare|write|export|convert|save|give me)\b[\s\S]{0,220}\bpdfs?\b/i.test(text)||
  /^(?:a\s+)?pdf(?:\s+please)?[.!]?$/i.test(text)||/\bpdf\s+(?:banao|bana do)\b/i.test(text));
 const multiple=pdf&&/\b(?:multiple|several|separate|two|three|four|[2-4])\s+(?:\w+\s+){0,3}(?:pdfs|documents|files)\b/i.test(text);
 const saved=!noPdf&&/\b(?:send|return|download|attach|open|show|give)\b[\s\S]{0,120}\b(?:file|files|document|documents|pdf|report|it|[a-z0-9_-]+\.[a-z0-9]{1,8})\b/i.test(text);
 const files=/\b(?:create|make|generate|export|convert|save)\b[\s\S]{0,160}\b(?:file|document|spreadsheet|csv|xlsx|image|png|svg|txt)\b/i.test(text);
 return {pdf,maximumPdfs:multiple?4:1,saved,files};
}
export const pdfTool=name=>/^(?:create|generate|make|export)_pdf(?:_file)?$/i.test(String(name));
export const pdfClaim=text=>/\b(?:created|generated|prepared|attached)\b[^!?\n]{0,180}\bpdf\b|\bpdf\b[^!?\n]{0,180}\b(?:created|generated|attached|ready)\b|\bcreate_pdf_file\b/i.test(String(text));
export function withheldPdfReply(request){
 return /^(?:hi|hello|hey|hello\s+ooo)[.!\s]*$/i.test(String(request).trim())
  ? 'Hi! How can I help you today?'
  : 'The AI returned an unsolicited PDF-related response, which I withheld. No PDF was sent or saved for this request. Please retry your question for a text reply.';
}
