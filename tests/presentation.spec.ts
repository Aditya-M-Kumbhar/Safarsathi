import { expect,test } from '@playwright/test';
import { policyConsentVersion } from '../packages/contracts/policies.ts';

test('billing documents are directly available and membership links stay hidden when payments are disabled',async({page})=>{
  const fixture=await (await page.request.get('/api/v1/bootstrap')).json();
  await page.route('**/api/v1/bootstrap',route=>route.fulfill({json:{...fixture,mode:'pilot',billing:{enabled:false,entitled:false,paidUntil:null,subscription:null}}}));
  await page.goto('/');
  await expect(page.locator('footer').getByRole('link',{name:'About us'})).toBeVisible();
  await expect(page.locator('footer').getByRole('link',{name:'Membership',exact:true})).toHaveCount(0);
  await expect(page.locator('footer').getByRole('link',{name:'Cancellation and refunds'})).toHaveCount(0);
  for(const [path,heading] of [['/about-us','About RideNSync'],['/contact-us','Contact us'],['/pricing','Membership pricing'],['/cancellation-and-refund-policy','Cancellation and Refund Policy'],['/sample-invoice','Sample invoice']]){
    await page.goto(path);await expect(page.getByRole('heading',{name:heading,exact:true})).toBeVisible();
  }
});

test('verified owner administration displays payment availability control',async({page})=>{
  const fixture=await (await page.request.get('/api/v1/bootstrap')).json();
  let enabled=false;
  await page.route('**/api/v1/bootstrap',route=>route.fulfill({json:{...fixture,mode:'pilot',managed:{open:true,canOperate:true,canReview:true},actor:{id:'10000000-0000-4000-8000-000000000001',name:'Synthetic owner',owner:true,assurance:'aal1'},billing:{enabled,entitled:true,paidUntil:null,subscription:null,admin:{configured:true,canManage:true,pendingCancellations:0}}}}));
  await page.route('**/api/v1/me/notifications',route=>route.fulfill({json:[]}));
  await page.route('**/api/v1/billing/availability',route=>{enabled=Boolean(route.request().postDataJSON().enabled);return route.fulfill({json:{enabled}});});
  await page.goto('/admin');
  await expect(page.getByRole('heading',{name:'Account security'})).toHaveCount(0);
  await page.getByRole('navigation',{name:'Platform administration'}).getByRole('link',{name:'Billing'}).click();
  await expect(page.getByRole('button',{name:'Enable payments',exact:true})).toBeEnabled();
  await page.getByRole('button',{name:'Enable payments',exact:true}).click();
  await expect(page.getByRole('button',{name:'Disable payments',exact:true})).toBeVisible();
  await expect(page.getByRole('navigation',{name:'Platform administration'}).getByRole('link',{name:'Billing'})).toHaveAttribute('aria-current','page');
  await page.getByRole('button',{name:'Disable payments',exact:true}).click();
  await expect(page.getByRole('button',{name:'Enable payments',exact:true})).toBeVisible();
});

test('membership checkout requires consent and waits for backend-confirmed access',async({page})=>{
  const fixture=await (await page.request.get('/api/v1/bootstrap')).json();
  let entitled=false;
  const billing=()=>({enabled:true,entitled,paidUntil:entitled?new Date(Date.now()+30*86400000).toISOString():null,subscription:entitled?{state:'active',cancellationRequested:false}:null});
  await page.route('**/api/v1/bootstrap',route=>route.fulfill({json:{...fixture,mode:'pilot',managed:{open:true},actor:{id:'10000000-0000-4000-8000-000000000001',name:'Synthetic member'},billing:billing()}}));
  await page.route('**/api/v1/billing/status',route=>route.fulfill({json:billing()}));
  await page.route('**/api/v1/billing/quote',route=>route.fulfill({json:{currency:'INR',amount:3000}}));
  await page.route('**/api/v1/billing/receipts',route=>route.fulfill({json:[]}));
  await page.route('**/api/v1/me/notifications',route=>route.fulfill({json:[]}));
  await page.route('https://checkout.razorpay.com/v1/checkout.js',route=>route.fulfill({contentType:'application/javascript',body:'window.Razorpay=class {constructor(options){this.options=options} on(){} open(){this.options.handler({razorpay_payment_id:"pay_example",razorpay_subscription_id:this.options.subscription_id,razorpay_signature:"synthetic"})}}'}));
  await page.route('**/api/v1/billing/checkout',route=>{expect(route.request().postDataJSON()).toEqual({accepted:true,price:{currency:'INR',amount:3000},method:'autopay',communityId:null});return route.fulfill({json:{keyId:'rzp_test_fixture',subscriptionId:'sub_example'}});});
  await page.route('**/api/v1/billing/refresh',route=>{expect(route.request().postDataJSON().razorpay_subscription_id).toBe('sub_example');entitled=true;return route.fulfill({json:billing()});});
  await page.goto('/subscription');
  const pay=page.getByRole('button',{name:'Continue to secure payment'});
  await expect(pay).toBeDisabled();
  await page.getByRole('checkbox',{name:/I authorise ₹30 monthly renewals/}).check();
  await pay.click();
  await expect(page.getByText(/Active until/)).toBeVisible();
  await expect(page.getByText('Your membership is active.')).toBeVisible();
});

test('Google sign-in requires explicit consent and preserves the return path',async({page})=>{
  const fixture=await (await page.request.get('/api/v1/bootstrap')).json();
  await page.route('**/api/v1/bootstrap',route=>route.fulfill({json:{...fixture,mode:'pilot',actor:null}}));
  const requests:URL[]=[];
  await page.route('**/api/v1/auth/google/start?*',route=>{
    requests.push(new URL(route.request().url()));
    return route.fulfill({contentType:'text/html',body:'Sign-in provider preview'});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto('/auth?next=%2Fmy-rides');
  const button=page.getByRole('button',{name:'Continue with Google'});
  const checkbox=page.getByRole('checkbox',{name:/I agree to the Terms of Service/});
  await expect(button).toBeDisabled();
  await expect(checkbox).not.toBeChecked();
  await expect(page.locator('.auth-consent').getByRole('link',{name:'Terms of Service'})).toHaveAttribute('href','/terms');
  await expect(page.locator('.auth-consent').getByRole('link',{name:'Privacy Policy'})).toHaveAttribute('href','/privacy');
  await expect(page.locator('.auth-policy-review').getByRole('link',{name:'Legal policies'})).toHaveAttribute('href','/legal');
  const driverRules=page.locator('.auth-policy-review').getByRole('link',{name:'Driver rules, licensing and fares'});
  await expect(driverRules).toHaveAttribute('href','/driver-rules');
  expect((await driverRules.boundingBox())!.y).toBeLessThan((await checkbox.boundingBox())!.y);
  await checkbox.check();
  await expect(button).toBeEnabled();
  await checkbox.uncheck();
  await expect(button).toBeDisabled();
  expect(requests).toHaveLength(0);
  await checkbox.check();
  await button.click();
  await expect(page.getByText('Sign-in provider preview')).toBeVisible();
  expect(requests).toHaveLength(1);
  expect(requests[0].searchParams.get('consent')).toBe(policyConsentVersion);
  expect(requests[0].searchParams.get('next')).toBe('/my-rides');
});

test('branded startup loader remains responsive and clears on retry',async({page})=>{
  const html=await (await page.request.get('/')).text();
  expect(html).toContain('class="brand-loading brand-loading--splash"');
  const fixture=await (await page.request.get('/api/v1/bootstrap')).json();
  let release!:()=>void;
  const pending=new Promise<void>(resolve=>{release=resolve;});
  let attempts=0;
  await page.route('**/api/v1/bootstrap',async route=>{
    if (++attempts===1) {
      await pending;
      await route.fulfill({status:503,json:{message:'Temporarily unavailable'}});
    } else await route.fulfill({json:fixture});
  });
  await page.setViewportSize({width:390,height:844});
  await page.emulateMedia({reducedMotion:'reduce'});
  await page.goto('/');
  const splash=page.locator('.brand-loading--splash');
  try {
    await expect(splash).toBeVisible();
    await expect(splash.getByText('Loading RideNSync…')).toBeVisible();
    await expect.poll(()=>splash.locator('img').evaluate(img=>(img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    for(const [width,height,logoWidth] of [[390,844,144],[768,1024,184.32],[1440,900,216]]){
      await page.setViewportSize({width,height});
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
      expect((await splash.locator('img').boundingBox())!.width).toBeCloseTo(logoWidth,0);
    }
  } finally { release(); }
  await expect(splash).toHaveCount(0);
  await page.getByRole('button',{name:'Try again'}).click();
  await expect(page.getByRole('navigation',{name:'Main navigation'})).toBeVisible();
  await expect(splash).toHaveCount(0);
});

test('RideNSync map-first layout fits desktop, tablet and mobile screens',async({page},testInfo)=>{
  const bootstrap=await (await page.request.get('/api/v1/bootstrap')).json();
  await page.route('**/api/v1/bootstrap',route=>route.fulfill({json:{...bootstrap,roadPreview:true,
    actor:{id:'10000000-0000-4000-8000-000000000001',name:'Aarav',verified:false},managed:{open:true}}}));
  await page.setViewportSize({width:1440,height:900});
  await page.goto('/');
  await expect(page.getByRole('heading',{name:'Find a ride',exact:true})).toBeVisible();
  await page.getByLabel('Search country').selectOption('in');
  // A screenshot can use live public map tiles, or show the honest map loading or retry state.
  await page.getByRole('region',{name:'Journey map'}).getByRole('button',{name:'Zoom in'}).waitFor({timeout:16000}).catch(()=>{});
  await page.evaluate(()=>document.fonts.ready);
  for(const [width,height] of [[1440,900],[768,1024],[390,844]]){
    await page.setViewportSize({width,height});
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
    await expect(page.locator('.brand-wordmark')).toBeVisible();
    await page.waitForTimeout(650);
    await page.screenshot({path:testInfo.outputPath(`ridensync-${width}.png`)});
  }
  const sheet=page.locator('.planner-sheet');
  const handle=page.getByRole('button',{name:'Resize journey panel, half'});
  await handle.click();await expect(sheet).toHaveAttribute('data-level','full');
  await page.getByRole('button',{name:'Resize journey panel, full'}).click();await expect(sheet).toHaveAttribute('data-level','peek');
  await page.getByRole('button',{name:'Resize journey panel, peek'}).click();await expect(sheet).toHaveAttribute('data-level','half');
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.waitForTimeout(250);
  const surface=page.locator('.planner-workspace>.map-panel');
  const surfaceSize=()=>surface.evaluate(element=>({width:element.clientWidth,height:element.clientHeight}));
  const initial=await surfaceSize();
  const handleBox=await handle.boundingBox();
  expect(handleBox).not.toBeNull();
  const canvas=page.locator('.planner-workspace .maplibregl-canvas');
  const initialCanvas=await canvas.count()?await canvas.evaluate(element=>({width:(element as HTMLCanvasElement).width,height:(element as HTMLCanvasElement).height})):null;
  await page.mouse.move(handleBox!.x+handleBox!.width/2,handleBox!.y+handleBox!.height/2);
  await page.mouse.down();
  await page.mouse.move(handleBox!.x+handleBox!.width/2,handleBox!.y-85,{steps:8});
  await expect(sheet).toHaveAttribute('data-dragging','true');
  await expect(sheet).toHaveAttribute('data-level','half');
  expect(await surfaceSize()).toEqual(initial);
  expect(await page.evaluate(()=>window.scrollY)).toBe(0);
  await page.mouse.up();
  await expect(sheet).toHaveAttribute('data-level','full');
  await expect(sheet).not.toHaveAttribute('data-dragging');
  expect(await surfaceSize()).toEqual(initial);
  if(initialCanvas)expect(await canvas.evaluate(element=>({width:(element as HTMLCanvasElement).width,height:(element as HTMLCanvasElement).height}))).toEqual(initialCanvas);
  await expect(page.locator('.site-header').getByRole('link',{name:'Contact us'})).toHaveAttribute('href','mailto:ridensyncofficial@gmail.com');
  await page.setViewportSize({width:320,height:720});
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBe(320);
  const actions=await page.locator('.header-actions').boundingBox();
  expect(actions!.x+actions!.width).toBeLessThanOrEqual(320);
});

test('driver licensing and expense rules are public and policy headings are not repeated',async({page})=>{
  await page.goto('/driver-rules');await expect(page.getByRole('heading',{name:'Driver rules, licensing and fares'})).toBeVisible();
  await expect(page.getByText(/each individual|Individual passengers may contribute up to 25%/)).toBeVisible();
  await expect(page.getByText(/14 carpooling arrangements/)).toBeVisible();
  await expect(page.getByRole('link',{name:'Maharashtra Motor Vehicle Aggregator Rules, 2026'})).toBeVisible();
  await expect(page.locator('nav[aria-label="Contents"]')).toHaveCount(0);
  await page.goto('/travel-expense-policy');await expect(page.getByText('Shared journeys',{exact:true})).toHaveCount(1);
  await page.goto('/legal');await expect(page.getByRole('main').getByRole('link',{name:'Driver rules, licensing and fares'})).toHaveAttribute('href','/driver-rules');
});

test('mobile navigation labels stay inside their own tabs on narrow phones',async({page})=>{
  const fixture=await (await page.request.get('/api/v1/bootstrap')).json();
  await page.route('**/api/v1/bootstrap',route=>route.fulfill({json:{...fixture,actor:{id:'10000000-0000-4000-8000-000000000001',name:'Synthetic member',verified:false},managed:{open:true}}}));
  await page.route('**/api/v1/me/notifications',route=>route.fulfill({json:[]}));
  await page.goto('/about-us');
  const nav=page.getByRole('navigation',{name:'Main navigation'});
  await expect(nav).toBeVisible();
  await page.evaluate(()=>document.fonts.ready);
  for(const width of [320,360,375,390,412,430,768]){
    await page.setViewportSize({width,height:844});
    for(const path of ['/communities','/inbox']){
      await page.goto(path);
      await expect(nav.getByRole('link',{name:path==='/communities'?'Communities':'Inbox'})).toHaveAttribute('aria-current','page');
      await page.evaluate(()=>document.fonts.ready);
      const tabs=await nav.locator('a').evaluateAll(links=>links.map(link=>{
        const box=link.getBoundingClientRect(),label=link.querySelector('span')!;
        const range=document.createRange();range.selectNodeContents(label);
        const text=range.getBoundingClientRect();
        return {left:box.left,right:box.right,top:box.top,bottom:box.bottom,textLeft:text.left,textRight:text.right,textTop:text.top,textBottom:text.bottom,width:box.width,height:box.height};
      }));
      expect(tabs).toHaveLength(5);
      for(const [index,tab] of tabs.entries()){
        expect(tab.width).toBeGreaterThanOrEqual(44);
        expect(tab.height).toBeGreaterThanOrEqual(44);
        expect(tab.textLeft).toBeGreaterThanOrEqual(tab.left-0.5);
        expect(tab.textRight).toBeLessThanOrEqual(tab.right+0.5);
        expect(tab.textTop).toBeGreaterThanOrEqual(tab.top);
        expect(tab.textBottom).toBeLessThanOrEqual(tab.bottom);
        if(index>0)expect(tab.left).toBeGreaterThanOrEqual(tabs[index-1].right-0.5);
      }
    }
  }
});

test('privacy policy is readable as public HTML without JavaScript',async({browser,request})=>{
  const response=await request.get('/privacy');
  expect(response.ok()).toBe(true);
  const html=await response.text();
  expect(html).toContain('Privacy Policy | RideNSync');
  expect(html).toContain('Google account data and sign-in');
  expect(html).toContain('Retention and your choices');
  expect(html).toContain('ridensyncofficial@gmail.com');
  const context=await browser.newContext({javaScriptEnabled:false});
  try{
    const page=await context.newPage();
    await page.goto('/privacy');
    await expect(page.getByRole('heading',{name:'Privacy Policy',exact:true})).toBeVisible();
    await expect(page.getByRole('heading',{name:'Google account data and sign-in'})).toBeVisible();
    await expect(page.getByRole('link',{name:'Google Account connections'})).toBeVisible();
    await expect(page.getByText('RideNSync does not sell Google user data',{exact:false})).toBeVisible();
  }finally{await context.close();}
});

test('search engines can discover the public website and sitemap',async({request})=>{
  const home=await request.get('/');
  expect(home.ok()).toBe(true);
  const html=await home.text();
  expect(html).toContain('<link rel="canonical" href="https://ridensync.in/">');
  expect(html).toContain('"@type":"WebSite","name":"RideNSync","url":"https://ridensync.in/"');
  expect(html).toContain('RideNSync — Community Carpooling');
  const robots=await request.get('/robots.txt');
  expect(await robots.text()).toContain('Sitemap: https://ridensync.in/sitemap.xml');
  const sitemap=await request.get('/sitemap.xml');
  expect(sitemap.ok()).toBe(true);
  const xml=await sitemap.text();
  expect(xml).toContain('<loc>https://ridensync.in/</loc>');
  expect(xml).toContain('<loc>https://ridensync.in/privacy</loc>');
  expect(xml).not.toContain('/admin');
  expect(xml).not.toContain('/my-rides');
});
