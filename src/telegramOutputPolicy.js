// Current request plus optional app-verified immediate delivery, never saved/model-claimed history.
export function telegramOutputPolicy(request,{recentPdfDelivered=false}={}){
 const text=String(request||'').trim().replace(/\bpdff+\b/gi,'pdf').replace(/\bpagess+\b/gi,'pages').replace(/\bfilee+\b/gi,'file').replace(/\bgivee+\b/gi,'give').replace(/\biamge\b/gi,'image');
 const noPdf=/\b(?:no\s+pdfs?|not\s+(?:an?\s+)?pdfs?|without\s+(?:a\s+)?pdfs?|(?:do\s+not|don't|dont|never)\s+(?:create|make|generate|send|attach|export)(?:\s+\w+){0,4}\s+pdfs?)\b/i.test(text);
 const noFiles=/\b(?:no|without)\s+(?:any\s+)?(?:files?|attachments?|downloads?)\b|\b(?:answer|reply)\s+(?:in\s+)?(?:plain\s+)?text\s+only\b|\binline\s+only\b|\b(?:do not|don't|dont|never)\s+(?:create|make|generate|send|attach|export)\s+(?:(?:any|a|the)\s+)?(?:files?|attachments?|downloads?)\b/i.test(text);
 const question=text.replace(/^(?:(?:hello+|hi+|hey+|bro+[ro]*)[,!\s]+)+/i,'');
 const instructional=/^(?:please\s+)?(?:how|why|what|explain|read|summarize|summarise|analyse|analyze|tell me (?:how|why|what))\b/i.test(question);
 const explicit=/\bpdfs?\b/i.test(text)&&!instructional&&(
  /\b(?:create|make|generate|prepare|write|export|convert|save|give me|design|build|improve|redesign|restyle|update|edit|enhance|revise|polish)\b[\s\S]{0,400}\bpdfs?\b/i.test(text)||
  /\bpdfs?\b[\s\S]{0,120}\b(?:improve|redesign|restyle|update|edit|enhance|revise|polish|cooler|better)\b/i.test(text)||
  /\b(?:want|need)\s+(?:an?\s+)?pdfs?\b/i.test(text)||/\bgive\s+(?:(?:me|the|a|an)\s+){0,2}pdfs?\b/i.test(text)||
  /^(?:an?\s+)?pdf(?:\s+please)?[.!]?$/i.test(text)||/\bpdf\s+(?:banao|bana do)\b/i.test(text));
 // Only application-verified immediate delivery can authorize a referential layout edit.
 const editFollowup=recentPdfDelivered&&!instructional&&/^(?:(?:please|bro+[ro]*)[,!\s]+)*(?:(?:make|improve|redesign|restyle|update|edit|enhance|revise|polish)\s+(?:it|that|this|the layout|its layout)\b|(?:improve|redesign|restyle|polish)\s+(?:the\s+)?(?:layout|design)\b)/i.test(text)&&!/\b(?:explain|how|why|instead|text only|inline|no files?)\b/i.test(text);
 const designEdit=editFollowup&&(!/\bmake\b/i.test(text)||/\b(?:better|cooler|readable|professional|layout|design|colour|color|spacing|font|beautiful|polished|cleaner|larger|smaller)\b/i.test(text));
 const pdf=!noFiles&&!noPdf&&!isCapabilitiesRequest(text)&&(explicit||designEdit);
 const multiple=pdf&&/\b(?:multiple|several|separate|two|three|four|[2-4])\s+(?:\w+\s+){0,3}(?:pdfs|documents|files)\b/i.test(text);
 const saved=!noFiles&&!instructional&&!noPdf&&/\b(?:send|return|download|attach|open|show|give)\b[\s\S]{0,120}\b(?:file|files|document|documents|pdf|report|it|[a-z0-9_-]+\.[a-z0-9]{1,8})\b/i.test(text);
 const imageDelivery=/\b(?:give|send|show)\b(?:\s+(?:me|us))?\s+(?:an?\s+|the\s+)?(?:[a-z]+\s+){0,8}(?:image|picture|illustration|drawing|icon|svg|png)\b/i.test(text)&&!/\b(?:existing|saved|previous|earlier|uploaded)\b/i.test(text);
 const files=!noFiles&&!instructional&&!isCapabilitiesRequest(text)&&(imageDelivery||/\b(?:create|make|generate|export|convert|save|draw|illustrate|render|build|write)\b[\s\S]{0,160}(?:\b(?:file|document|spreadsheet|csv|xlsx|image|picture|icon|illustration|drawing|chart|png|svg|txt|json|yaml|html|css|script|code)\b|\.[a-z][a-z0-9_-]{0,31}\b)/i.test(text));
 const offer=!noFiles&&(saved||files||/\b(?:pin|find|locate|select)\b[\s\S]{0,120}\b(?:file|files|document|pdf|report|sheet|spreadsheet|workbook|[a-z0-9_-]+\.[a-z0-9]{1,8})\b/i.test(text));
 const pageMatch=text.match(/\b(\d{1,2})[ -]*pages?\b/i);
 const requestedPages=pdf&&pageMatch&&Number(pageMatch[1])>=1&&Number(pageMatch[1])<=40?Number(pageMatch[1]):null;
 return {pdf,maximumPdfs:multiple?4:1,saved,files,offer,requestedPages};
}
export const pdfTool=name=>/^(?:create|generate|make|export)_pdf(?:_file)?$/i.test(String(name));
// Match completion assertions, not capability descriptions, disclaimers or questions.
export const pdfClaim=text=>/^(?:just\s+)?(?:created|generated|prepared|attached|exported)\b[^!?\n]{0,180}\bpdf\b|\b(?:i|we)(?:(?:['’]ve)|\s+have)?\s+(?:just\s+)?(?:created|generated|prepared|attached|made|exported)\b[^!?\n]{0,180}\bpdf\b|\b(?:your|the|this)\b[^!?\n]{0,100}\bpdf\b[^!?\n]{0,100}\b(?:is|was|has been)\s+(?:created|generated|attached|ready)\b|\bpdf\s+(?:is|was)\s+(?:ready|attached)\b/im.test(String(text));
export const CAPABILITY_RULE='Describe Telegram capabilities accurately: the virtual CLI cannot execute JavaScript, Lua or host programs. No sampled-video-frame interpretation is implemented here. Supported spreadsheet uploads can be read; bounded native DOCX, single-sheet XLSX, PPTX, ODT and EPUB generation are supported through client file tools. Do not claim arbitrary binary-format generation. Supported generated outputs are validated text/source, JSON/CSV, SVG images and explicitly requested PDFs. Web/vision features depend on configured available tools. Mentioning PDF capabilities does not authorize creating a file.';
export function capabilityKind(request){
 const text=String(request).trim().replace(/^[A-Za-z0-9_]{1,64}:\s*/, '').replace(/^(?:(?:hello+|hi+|hey+|bro+[ro]*|please)[,\s!.]+)+/i,'');
 if(/^what\s+can\s+(?:u|you)\s+do+[.!?\s]*$|^what are your capabilities[.!?\s]*$/i.test(text))return 'general';
 if(/^can\s+(?:u|you)\s+(?:run|use|execute)\s+curl(?:\s+(?:cmds?|commands?))?[.!?\s]*$/i.test(text))return 'curl';
 if(/^can\s+(?:u|you)\s+(?:create|make|generate|convert|read|analyze|analyse)\s+(?:pdfs?|files?|spreadsheets?|images?|svgs?|documents?)(?:\s+(?:files?|to pdf))?[.!?\s]*$/i.test(text))return 'files';
 return null;
}
export const isCapabilitiesRequest=request=>capabilityKind(request)!==null;
const staleConversionError=text=>/\b(?:cannot|can't|unable|sorry)\b[^!?\n]{0,150}\bconvert\b[^!?\n]{0,150}\bsvg\b|\b(?:need|require)\b[^!?\n]{0,60}\bvalid svg\b|\bnot (?:a |an )?valid svg\b|\b(?:cannot|can't)\b[^!?\n]{0,100}\bconvert\b[^!?\n]{0,60}\bpdf\b/i.test(text);
export function inlineReplyWithoutPdfClaims(text,request){
 if(!String(text||'').trim())return '';
 // Do not publish known unsupported capability claims even if the provider ignores rules.
 if(isCapabilitiesRequest(request)&&/\b(?:all|complete|unlimited)\b[^.!?\n]{0,50}\b(?:past chats|chat history)\b/i.test(String(text)))return withheldPdfReply(request);
 const clean=String(text||'').split('\n').map(line=>line.split(/(?<=[.!?])\s+(?=[A-Z])/u).filter(sentence=>!pdfClaim(sentence)&&!(!telegramOutputPolicy(request).files&&staleConversionError(sentence))&&!/^\s*(?:Tools? used:\s*)?create_pdf_file\b/i.test(sentence)).join(' ')).filter(line=>!/^\s*Tools? used:.*\bcreate_pdf_file\b/i.test(line)).join('\n').replace(/\n{3,}/g,'\n\n').trim();
 return clean||withheldPdfReply(request);
}
export function withheldPdfReply(request){
 if(capabilityKind(request)==='curl')return 'Yes—when enabled and authorized, I can use restricted curl-style tools for bounded public HTTPS GET requests. They are not a host shell: no POST actions, private/local addresses, credentials, pipes or arbitrary program execution. Tell me the public URL you want to read; no command has been run yet.';
 if(isCapabilitiesRequest(request))return 'I can answer questions, explain and rewrite text, help with code, and analyze supported uploaded documents and spreadsheets. I can offer your authorized saved files and create supported files when you ask. Web and image features depend on the available services. The virtual CLI does not execute uploaded programs. This client supports bounded DOCX and single-sheet XLSX generation, but not video-frame interpretation. Chat recall is limited to available authorized stored history, not every past chat.';
 return /^(?:hi|hello|hey|hello\s+ooo)[.!\s]*$/i.test(String(request).trim())
  ? 'Hi! How can I help you today?'
  : 'The AI returned an unrelated file-generation response instead of answering your current question. No PDF was requested or delivered. Please retry your current question.';
}

// Explicit references retain bounded conversation/file context; standalone questions do not.
export function usesPriorTaskContext(request){
 const text=String(request||'').trim();
 if(/\b(?:it|its|that|this|those|these|them|previous|above|earlier|attached|uploaded|file|document|pdf|svg|continue|resume|again|instead)\b/i.test(text))return true;
 return !/^(?:(?:bro+[ro]*|please|hello|hi|hey)[,!.\s]+)*(?:what|who|when|where|why|how|can|could|tell|search|find|look up)\b|\b(?:weather|temperature|temp)\b/i.test(text);
}
