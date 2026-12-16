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
