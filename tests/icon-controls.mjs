import assert from 'node:assert/strict';

// Keep keyboard and touch affordances when a labelled action changes to artwork.
export async function iconControl(page, selector, name, symbol) {
  const button=page.locator(selector);
  await button.waitFor({state:'visible'});
  await button.scrollIntoViewIfNeeded();
  await page.waitForFunction(([selector,name])=>document.querySelector(selector)?.getAttribute('aria-label')===name,[selector,name]);
  await button.evaluate(async button=>{
    const dialog=button.closest('dialog');
    if(dialog) await Promise.allSettled(dialog.getAnimations().map(a=>a.finished));
  });
  const state=await button.evaluate(el=>{
    const box=el.getBoundingClientRect(), svg=el.querySelector('svg');
    const hit=document.elementFromPoint(box.x+box.width/2,box.y+box.height/2);
    return {
      tag:el.tagName, text:el.innerText.trim(), label:el.getAttribute('aria-label'), title:el.title,
      href:svg?.querySelector('use')?.getAttribute('href'), hidden:svg?.getAttribute('aria-hidden'),
      art:svg?.getBoundingClientRect().width>=20 && svg?.querySelector('use')?.getBBox().width>8,
      enabled:!el.disabled && el.tabIndex>=0, unobscured:hit?.closest('button')===el,
      target:box.width>=43.99 && box.height>=43.99
    };
  });
  assert.deepEqual(state,{tag:'BUTTON',text:'',label:name,title:name,href:'#i-'+symbol,hidden:'true',
    art:true,enabled:true,unobscured:true,target:true},selector+' · '+name);
  assert(await button.and(page.getByRole('button',{name,exact:true})).isVisible());
}

export async function editorControls(page) {
  await iconControl(page,'#random','Surprise me','die');
  assert.equal(await page.locator('#offlineHint').count(),0);
  assert(!/saved in this browser only|you can edit it here later/i.test(await page.locator('#editor').innerText()));
}
