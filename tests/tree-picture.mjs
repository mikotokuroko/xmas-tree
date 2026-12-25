import assert from 'node:assert/strict';
import { readFile,writeFile,mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import sharp from 'sharp';

export async function downloadTree(page, selector='#exportTree', keyboard=false, example=''){
  const button=page.locator(selector);
  await button.waitFor({state:'visible'});
  const available=await button.evaluate(el=>{
    const box=el.getBoundingClientRect();
    return el.innerText.trim()==='' && el.title==='Save or share your tree' &&
      el.getAttribute('aria-label')===el.title && box.height>=44 && box.width>=44;
  });
  assert(available,'PNG action has a name, tooltip and touch target');
  if(keyboard)await button.press('Enter');else await button.tap();
  await page.waitForSelector('#exportCard[open] #cardPreview:not([hidden])');
  const download=page.locator('#savePng');
  assert.equal(await download.getAttribute('aria-label'),'Export your tree as PNG');
  const [file]=await Promise.all([
    page.waitForEvent('download',{timeout:17000}),
    keyboard?download.press('Enter'):download.tap()
  ]);
  assert.equal(file.suggestedFilename(),'Christmas-Tree.png');
  assert.equal(await file.failure(),null);
  const bytes=await readFile(await file.path());
  const metadata=await sharp(bytes).metadata();
  assert.equal(metadata.format,'png');
  assert.equal(metadata.width,1068);assert.equal(metadata.height,1910);
  assert.equal(metadata.exif,undefined);
  for(let at=8;at+12<=bytes.length;){
    const type=bytes.toString('ascii',at+4,at+8);
    assert(!['tEXt','iTXt','zTXt','eXIf'].includes(type),'No text, URLs or EXIF in image');
    at+=bytes.readUInt32BE(at)+12;
  }
  const pixels=await sharp(bytes).resize(267,478).removeAlpha().raw().toBuffer();
  assert(new Set(pixels).size>120,'Expected a detailed painting');
  if(example && process.env.TREE_CAPTURE){
    const dir=join('test-results','self-service');
    await mkdir(dir,{recursive:true});
    await writeFile(join(dir,example+'.png'),bytes);
  }
  await file.delete();
  if(keyboard)await page.keyboard.press('Escape');else await page.locator('#exportCard .close').tap();
  await page.waitForSelector('#exportCard',{state:'hidden'});
  return pixels;
}
export function difference(first,second){
  assert.equal(first.length,second.length);
  let sum=0;
  for(let i=0;i<first.length;i++) sum+=Math.abs(first[i]-second[i]);
  return sum/first.length;
}
