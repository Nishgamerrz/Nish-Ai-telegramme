import {test} from 'node:test';
import assert from 'node:assert/strict';
import {telegramOutputPolicy,pdfClaim} from '../src/telegramOutputPolicy.js';
test('only explicit current PDF requests permit generation; reading and negation do not',()=>{
 for(const text of ['Hi.','Can','Hello ooo','Read report.pdf','Explain PDFs','Make a guide, no PDF',"Don't create a PDF",'Make a PDF without a PDF'])assert.equal(telegramOutputPolicy(text).pdf,false,text);
 for(const text of ['Make a PDF','Create a trees PDF','Please generate a PDF about trees','Can you make a PDF?','PDF please','pdf banao'])assert.equal(telegramOutputPolicy(text).pdf,true,text);
 assert.equal(telegramOutputPolicy('Make a two page PDF').maximumPdfs,1);
 assert.equal(telegramOutputPolicy('Create two separate PDFs').maximumPdfs,4);
 assert.equal(telegramOutputPolicy('Please return my earlier document').saved,true);
 assert.equal(telegramOutputPolicy('Hello ooo').saved,false);
 assert.equal(telegramOutputPolicy('Send me report.pdf').pdf,false);
 assert.equal(telegramOutputPolicy('Send me report.txt').saved,true);
 assert.equal(telegramOutputPolicy("Don't send a PDF").saved,false);
 assert.equal(telegramOutputPolicy('Make a txt file').files,true);
 assert.equal(pdfClaim('Your trees guide PDF was created.'),true);
 assert.equal(pdfClaim('I created hello_ooo_response.pdf'),true);
});

test('colloquial creation and explicit redesign work for every user; old PDF intent never grants a fresh file',()=>{
 for(const text of ['Can u create an pdf about trees','Brorororo make it much cooler and better gui in pdf brooo','Could u please make a PDF','Broooo redesign my PDF','Improve the PDF layout'])assert.equal(telegramOutputPolicy(text).pdf,true,text);
 assert.equal(telegramOutputPolicy('Make it cooler',{previousPdf:true}).pdf,false);
 assert.equal(telegramOutputPolicy('Make it cooler',{previousPdf:false}).pdf,false);
 assert.equal(telegramOutputPolicy('Hi',{previousPdf:true}).pdf,false);
 assert.equal(telegramOutputPolicy('Read this PDF',{previousPdf:true}).pdf,false);
 assert.equal(telegramOutputPolicy('Explain how to create a PDF').pdf,false);
 assert.equal(telegramOutputPolicy('No PDF, make it better',{previousPdf:true}).pdf,false);
});

test('PDF capability descriptions and disclaimers are not document-completion claims',async()=>{
 const {inlineReplyWithoutPdfClaims,isCapabilitiesRequest}=await import('../src/telegramOutputPolicy.js');
 const capabilities='I can answer questions, read spreadsheets, and convert SVG to PDF when requested.\nI do not generate PDFs unless asked, and never add text such as "Created by Nish AI".\nPDF files can be created when you ask.';
 assert.equal(pdfClaim(capabilities),false);assert.equal(inlineReplyWithoutPdfClaims(capabilities,'Hello what can you do'),capabilities);
 assert.equal(isCapabilitiesRequest('Hello what can you do'),true);assert.equal(isCapabilitiesRequest('Broo what can you doo'),true);
 assert.equal(isCapabilitiesRequest('What can you do, delete my files'),false);
 const mixed='I can explain trees and read your supported files.\nYour trees PDF was created.\nI can help you write code.';
 assert.equal(inlineReplyWithoutPdfClaims(mixed,'Broo what can you doo'),'I can explain trees and read your supported files.\n\nI can help you write code.');
 const fallback=inlineReplyWithoutPdfClaims('Your trees PDF was created.','Hello what can you do');
 assert.match(fallback,/I can answer questions/);assert.doesNotMatch(fallback,/What would you like to know or change/);
 assert.equal(inlineReplyWithoutPdfClaims('','Hello what can you do'),'');
});
test('generic file capability questions are not export requests, but specific creation requests still work',async()=>{
 const {capabilityKind}=await import('../src/telegramOutputPolicy.js');
 assert.equal(capabilityKind('Can u run curl cmds'),'curl');assert.equal(capabilityKind('Nishgamerrz:\nCan u run curl cmds'),'curl');
 assert.equal(telegramOutputPolicy('Can you create PDFs?').pdf,false);
 assert.equal(telegramOutputPolicy('Can you generate images?').files,false);
 assert.equal(telegramOutputPolicy('Can u create an pdf about trees').pdf,true);
 assert.equal(telegramOutputPolicy('Create a PDF about trees').pdf,true);
});
test('layout follow-ups require verified recent delivery, never mere saved PDF history',()=>{
 for(const text of ['make it better','Please redesign the layout','Improve its layout','Make that more readable']){
  assert.equal(telegramOutputPolicy(text,{recentPdfDelivered:true}).pdf,true,text);
  assert.equal(telegramOutputPolicy(text).pdf,false,text);
 }
 for(const text of ['Hi','Hello','Can','What is a PDF?','What is the temperature?','Explain how to improve it','No PDF, make it better','Make it better inline','Make it better, no files','Make it rain']){
  assert.equal(telegramOutputPolicy(text,{recentPdfDelivered:true}).pdf,false,text);
 }
 assert.equal(pdfClaim('Just created old.pdf.'),true);
});
test('page count belongs to one requested PDF, not a request for many separate PDFs',()=>{
 const p=telegramOutputPolicy('Can you create an pdf about trees 5 pages');
 assert.equal(p.pdf,true);assert.equal(p.requestedPages,5);assert.equal(p.maximumPdfs,1);
 assert.equal(telegramOutputPolicy('Create a 5-page PDF').requestedPages,5);
 assert.equal(telegramOutputPolicy('Read a 5-page PDF').requestedPages,null);
 assert.equal(telegramOutputPolicy('Hi 5 pages').pdf,false);
});
test('custom extension requests and emphatic PDF requests remain explicit, never capability greetings',()=>{
 for(const text of ['Create shader.wgsl','Make a .customtype file'])assert.equal(telegramOutputPolicy(text).files,true,text);
 for(const text of ['Brororo giveeeee pdffffff fileeeeeee','give the PDF file'])assert.equal(telegramOutputPolicy(text).pdf,true,text);
 for(const text of ['Hello pdffffff','Can','Can you create PDFs?'])assert.equal(telegramOutputPolicy(text).pdf,false,text);
});
test('inline-only, no-file and explanatory questions never authorize artifacts',()=>{
 for(const text of ['Explain how to create a JSON file','Bro explain how to create an SVG','Tell me how to make shader.wgsl','Create a JSON example, no files','Create a PDF, inline only','Do not create files, explain SVG','Make a CSV example without attachments','Create an SVG, reply in plain text only']){
  const p=telegramOutputPolicy(text,{recentPdfDelivered:true});assert.equal(p.pdf,false,text);assert.equal(p.files,false,text);assert.equal(p.saved,false,text);assert.equal(p.offer,false,text);
 }
 for(const text of ['Create a text only PDF','Make a JSON file','Create a PDF without pictures','No PDF, create an SVG file']){
  const p=telegramOutputPolicy(text);assert.ok(p.pdf||p.files,text);
 }
});
test('colloquial give/send/show image requests enable generation, but reading, saved files and no-files do not',()=>{
 for(const text of ['Broo give an sunset image','Broo give a sunset image','give me an image of sunset','send me a sunset picture','show a sunset illustration'])assert.equal(telegramOutputPolicy(text).files,true,text);
 for(const text of ['Explain how to give an image','Read this image','give me the saved image','give me a sunset image, no files','What can you do with images?'])assert.equal(telegramOutputPolicy(text).files,false,text);
});
test('reported iamge typo uses the same bounded image intent without overriding no-files or reading questions',()=>{
 assert.equal(telegramOutputPolicy('Give an sunset iamge').files,true);
 assert.equal(telegramOutputPolicy('Give an sunset iamge, no files').files,false);
 assert.equal(telegramOutputPolicy('Explain what this iamge shows').files,false);
});
test('explicit icon creation activates safe image output without requiring the word image',()=>{
 for(const text of ['Create an gear icon','Make a settings icon','Give me a gear icon'])assert.equal(telegramOutputPolicy(text).files,true,text);
 for(const text of ['Explain a gear icon','What is an icon?','Create a gear icon, no files'])assert.equal(telegramOutputPolicy(text).files,false,text);
});
