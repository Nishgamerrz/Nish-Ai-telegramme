// Deterministic high-detail drawing; no image/network dependencies or random flakes.
export function detailedSvgPage(page){
 let seed=23+page;
 const rand=()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296);
 const shapes=Array.from({length:2000},()=>`<circle cx="${Math.floor(rand()*1100)}" cy="${Math.floor(rand()*1500)}" r="${2+Math.floor(rand()*10)}" fill="#${Math.floor(rand()*16777215).toString(16).padStart(6,'0')}"/>`).join('');
 return {filename:`trees_${page}.svg`,mediaType:'image/svg+xml',buffer:Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="1100" height="1500"><rect width="1100" height="1500" fill="white"/>${shapes}<text x="50" y="100" font-size="40">Trees ${page}</text></svg>`)};
}
