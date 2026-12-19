// Only complete small-talk messages qualify. Never match a greeting prefix on
// an actual question/action, or use old chat context to infer permission.
export function localConversationReply(value){
 const text=String(value||'').trim();
 if(!text||text.length>120)return null;
 if(/^(?:(?:hi+|he+y+|hello+|yo+|bro+[ro]*|ooo+|there)[,!.\s]*)+$/i.test(text))return 'Hi! How can I help you today?';
 if(/^(?:(?:hi+|he+y+|hello+|bro+[ro]*)[,!.\s]+)*(?:how are (?:you|u)|how\x27s it going)[?!.\s]*$/i.test(text))return 'I’m here and ready to help. What would you like to do?';
 if(/^(?:thanks+|thank (?:you|u))(?:\s+bro+[ro]*)?[!,.\s]*$/i.test(text))return 'You’re welcome!';
 return null;
}
