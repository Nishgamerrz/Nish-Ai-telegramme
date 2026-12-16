// Current user request only. Never infer permission from saved history or file content.
export function telegramOutputPolicy(request){
 const text=String(request||'').trim();
 const noPdf=/\b(?:no\s+pdfs?|not\s+(?:an?\s+)?pdfs?|without\s+(?:a\s+)?pdfs?|(?:do\s+not|don't|dont|never)\s+(?:create|make|generate|send|attach|export)(?:\s+\w+){0,4}\s+pdfs?)\b/i.test(text);
 const instructional=/^(?:please\s+)?(?:how|why|what|explain|read|summarize|summarise|analyse|analyze)\b/i.test(text);
 const explicit=/\bpdfs?\b/i.test(text)&&!instructional&&(
  /\b(?:create|make|generate|prepare|write|export|convert|save|give me|design|build|improve|redesign|restyle|update|edit|enhance|revise|polish)\b[\s\S]{0,400}\bpdfs?\b/i.test(text)||
  /\bpdfs?\b[\s\S]{0,120}\b(?:improve|redesign|restyle|update|edit|enhance|revise|polish|cooler|better)\b/i.test(text)||
  /\b(?:want|need)\s+(?:an?\s+)?pdfs?\b/i.test(text)||
  /^(?:an?\s+)?pdf(?:\s+please)?[.!]?$/i.test(text)||/\bpdf\s+(?:banao|bana do)\b/i.test(text));
 const pdf=!noPdf&&explicit;
 const multiple=pdf&&/\b(?:multiple|several|separate|two|three|four|[2-4])\s+(?:\w+\s+){0,3}(?:pdfs|documents|files)\b/i.test(text);
 const saved=!noPdf&&/\b(?:send|return|download|attach|open|show|give)\b[\s\S]{0,120}\b(?:file|files|document|documents|pdf|report|it|[a-z0-9_-]+\.[a-z0-9]{1,8})\b/i.test(text);
 const files=/\b(?:create|make|generate|export|convert|save|draw|illustrate|render|build|write)\b[\s\S]{0,160}\b(?:file|document|spreadsheet|csv|xlsx|image|picture|chart|png|svg|txt|json|yaml|html|css|script|code)\b/i.test(text);
 const offer=saved||files||/\b(?:pin|find|locate|select)\b[\s\S]{0,120}\b(?:file|files|document|pdf|report|sheet|spreadsheet|workbook|[a-z0-9_-]+\.[a-z0-9]{1,8})\b/i.test(text);
 return {pdf,maximumPdfs:multiple?4:1,saved,files,offer};
}
export const pdfTool=name=>/^(?:create|generate|make|export)_pdf(?:_file)?$/i.test(String(name));
export const pdfClaim=text=>/\b(?:created|generated|prepared|attached)\b[^!?\n]{0,180}\bpdf\b|\bpdf\b[^!?\n]{0,180}\b(?:created|generated|attached|ready)\b|\bcreate_pdf_file\b/i.test(String(text));
export function withheldPdfReply(request){
 return /^(?:hi|hello|hey|hello\s+ooo)[.!\s]*$/i.test(String(request).trim())
  ? 'Hi! How can I help you today?'
  : 'What would you like to know or change?';
}
