// Parse only direct user requests, never attachments, quoted context or model output.
export function parseChatAction(text){
 const input=String(text||'').trim();
 const match=input.match(/^(?:please\s+)?remind me (?:in|after)\s+(\d{1,7})\s*(seconds?|secs?|secends?|s|minutes?|mins?|m|hours?|hrs?|h)\b\s*[,,:-]?\s*(.*)$/i);
 if(match){
  const tail=match[3].trim();
  if(/\b(?:after|in)\s+(?:another\s+)?\d|\b(?:and|then)\b.*\d/i.test(tail))return{type:'clarify',message:'What should each reminder say, and how long from now for each one? Please include seconds, minutes or hours for every interval.'};
  const unit=match[2].toLowerCase(),delay=Number(match[1])*(unit.startsWith('h')?3600000:unit.startsWith('m')?60000:1000);
  if(delay<1000||delay>30*86400000)return{type:'clarify',message:'Choose a reminder between 1 second and 30 days from now.'};
  return{type:'reminder',delay,body:tail||'Your reminder'};
 }
 const note=input.match(/^(?:please\s+)?(?:remember(?: that)?|save (?:a )?note[: ]|note that)\s*[:,-]?\s+(.+)$/is);
 if(note)return{type:'note',body:note[1]};
 if(/^(?:please\s+)?remind me\b/i.test(input))return{type:'clarify',message:'How long from now, and what should I remind you about? For example: remind me after 20 seconds to check the oven.'};
 return null;
}
