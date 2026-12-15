export function salesPdf(){
 const objects=[
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
 ];
 const stream='BT /F1 12 Tf 72 720 Td (Sale total 25) Tj ET';objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
 let pdf='%PDF-1.4\n';const offsets=[0];for(let i=0;i<objects.length;i++){offsets.push(Buffer.byteLength(pdf));pdf+=`${i+1} 0 obj\n${objects[i]}\nendobj\n`;}
 const xref=Buffer.byteLength(pdf);pdf+=`xref\n0 ${objects.length+1}\n0000000000 65535 f \n`+offsets.slice(1).map(n=>`${String(n).padStart(10,'0')} 00000 n \n`).join('')+`trailer\n<< /Size ${objects.length+1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
 return Buffer.from(pdf);
}
export function scannedPdf(jpeg,{pages=1,mixed=false}={}){
 const objects=[Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),Buffer.alloc(0)];const kids=[];
 for(let i=0;i<pages;i++){
  const page=objects.length+1,contents=page+1,image=page+2;kids.push(`${page} 0 R`);
  objects.push(Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 900 180] /Resources << /XObject << /Im1 ${image} 0 R >> >> /Contents ${contents} 0 R >>`));
  const stream='q 900 0 0 180 0 0 cm /Im1 Do Q';objects.push(Buffer.from(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`));
  objects.push(Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width 900 /Height 180 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`),jpeg,Buffer.from('\nendstream')]));
 }
 if(mixed){const page=objects.length+1,contents=page+1,font=page+2;kids.unshift(`${page} 0 R`);objects.push(Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${contents} 0 R >>`));const stream='BT /F1 12 Tf 72 720 Td (Selectable business summary and sales report) Tj ET';objects.push(Buffer.from(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`));objects.push(Buffer.from('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'));}
 objects[1]=Buffer.from(`<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${kids.length} >>`);
 const chunks=[Buffer.from('%PDF-1.4\n')],offsets=[0];let size=chunks[0].length;
 for(let i=0;i<objects.length;i++){offsets.push(size);const chunk=Buffer.concat([Buffer.from(`${i+1} 0 obj\n`),objects[i],Buffer.from('\nendobj\n')]);chunks.push(chunk);size+=chunk.length;}
 chunks.push(Buffer.from(`xref\n0 ${objects.length+1}\n0000000000 65535 f \n`+offsets.slice(1).map(n=>`${String(n).padStart(10,'0')} 00000 n \n`).join('')+`trailer\n<< /Size ${objects.length+1} /Root 1 0 R >>\nstartxref\n${size}\n%%EOF`));return Buffer.concat(chunks);
}
export function formPdf(){
 const objects=[
 '<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [6 0 R] /NeedAppearances true >> >>',
 '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
 '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R /Annots [6 0 R] >>',
 '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
 ];
 const stream='BT /F1 12 Tf 72 720 Td (Customer form with stored account fields) Tj ET';objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
 objects.push('<< /Type /Annot /Subtype /Widget /FT /Tx /T (CustomerName) /V (Example Customer) /Rect [72 600 300 620] /P 3 0 R >>');
 let pdf='%PDF-1.4\n';const offsets=[0];for(let i=0;i<objects.length;i++){offsets.push(Buffer.byteLength(pdf));pdf+=`${i+1} 0 obj\n${objects[i]}\nendobj\n`;}
 const xref=Buffer.byteLength(pdf);pdf+=`xref\n0 ${objects.length+1}\n0000000000 65535 f \n`+offsets.slice(1).map(n=>`${String(n).padStart(10,'0')} 00000 n \n`).join('')+`trailer\n<< /Size ${objects.length+1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
 return Buffer.from(pdf);
}
