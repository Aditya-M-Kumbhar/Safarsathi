import { test, expect } from '@playwright/test';
import { buildDriverItinerary } from '../packages/matching/itinerary.ts';
import type { ManagedBooking } from '../packages/contracts/managed.ts';
import type { Point } from '../packages/contracts/road.ts';

const tripId = '41000000-0000-4000-8000-000000000001';
const sharingId = '41000000-0000-4000-8000-000000000002';
const driverId = '10000000-0000-4000-8000-000000000002';

test('unpaid riders see a membership dialog at ride selection and can dismiss it on mobile and desktop',async({page},testInfo)=>{
  const fixture=await (await page.request.get('/api/v1/bootstrap')).json();
  const billing={enabled:true,entitled:false,paidUntil:null,subscription:null};
  await page.route('**/api/v1/bootstrap',route=>route.fulfill({json:{...fixture,mode:'pilot',roadPreview:true,billing,managed:{open:true,canReview:false,canOperate:false},actor:{id:driverId,name:'Synthetic rider',verified:false}}}));
  await page.route('**/api/v1/me/notifications',route=>route.fulfill({json:[]}));
  await page.route('**/api/v1/billing/status',route=>route.fulfill({json:billing}));
  await page.route('**/api/v1/billing/quote',route=>route.fulfill({json:{currency:'INR',amount:3000}}));
  await page.route('**/api/v1/billing/receipts',route=>route.fulfill({json:[]}));
  const ride={id:tripId,driver_id:sharingId,driver:'Synthetic driver',driver_member:true,driver_verified:true,pickup:'Pune',dropoff:'Pandharpur',available:2,seats:2,state:'active',departure:new Date(Date.now()-3600000).toISOString(),arrival:new Date(Date.now()+14400000).toISOString(),match:{pickup:[74,18.53],dropoff:[75,18.53],pickupDistance:0,dropoffDistance:0,sharedMetres:100000,estimatedPickup:new Date(Date.now()+3600000).toISOString()}};
  await page.route('**/api/v1/managed/search',route=>route.fulfill({json:{rides:[ride],more:false,partial:false}}));
  await page.goto('/find');
  await expect(page.getByText('Membership · ₹30/month')).toHaveCount(0);
  await page.getByRole('button',{name:'Search rides'}).click();
  await expect(page.getByText('Journey in progress',{exact:true})).toBeVisible();
  await expect(page.getByRole('img',{name:'Active RideNSync member'})).toBeVisible();
  await expect(page.getByRole('img',{name:'Verified driver'})).toBeVisible();
  for(const width of [1440,390,320]){
    await page.setViewportSize({width,height:844});
    await page.getByRole('link',{name:'See ride'}).click();
    const dialog=page.getByRole('dialog',{name:'Help us keep RideNSync running'});
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText('Review your local price before payment.')).toBeVisible();
    await expect(dialog.getByRole('link',{name:'Start subscription'})).toBeVisible();
    expect(await dialog.evaluate(element=>element.scrollWidth<=element.clientWidth)).toBe(true);
    expect((await dialog.boundingBox())!.width).toBeLessThanOrEqual(Math.min(465,width-24));
    if(width===1440||width===390)await page.screenshot({path:testInfo.outputPath('membership-'+width+'.png')});
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(page).toHaveURL(/\/find$/);
  }
  await page.getByRole('link',{name:'See ride'}).click();
  await page.getByRole('link',{name:'Start subscription'}).click();
  await expect(page).toHaveURL(/\/subscription$/);
  await expect(page.getByRole('heading',{name:'Your membership'})).toBeVisible();
  await expect(page.getByRole('button',{name:'Continue to secure payment'})).toBeDisabled();
});

test('an unpaid driver can prepare a ride before the membership prompt',async({page})=>{
  const fixture=await (await page.request.get('/api/v1/bootstrap')).json();
  const billing={enabled:true,entitled:false,paidUntil:null,subscription:null};
  await page.route('**/api/v1/bootstrap',route=>route.fulfill({json:{...fixture,mode:'pilot',roadPreview:true,billing,managed:{open:true,canReview:false,canOperate:false},actor:{id:driverId,name:'Synthetic rider',verified:false}}}));
  await page.route('**/api/v1/me/notifications',route=>route.fulfill({json:[]}));
  await page.route('**/api/v1/managed/vehicle',route=>route.fulfill({json:null}));
  await page.route('**/api/v1/road/preview',route=>route.fulfill({json:{metres:3200,seconds:720,lines:[[[73.83,18.53],[73.85,18.54]]],legs:[]}}));
  let published=false;await page.route('**/api/v1/commands/managed/publish',route=>{published=true;return route.fulfill({json:{id:tripId}});});
  await page.goto('/offer/new');await page.getByLabel('Search country').selectOption('in');
  for(const [label,lat,lon] of [['Pickup','18.53','73.83'],['Drop-off','18.54','73.85']]){
    await page.locator('.address-field').filter({has:page.getByRole('combobox',{name:label,exact:true})}).getByText('Enter coordinates',{exact:true}).click();
    await page.getByLabel(label+' latitude').fill(lat);await page.getByLabel(label+' longitude').fill(lon);
    await page.getByRole('button',{name:'Set '+label.toLowerCase(),exact:true}).click();
  }
  await page.getByRole('button',{name:'Offer ride',exact:true}).click();
  await expect(page.getByRole('dialog',{name:'Help us keep RideNSync running'})).toBeVisible();
  expect(published).toBe(false);
  await page.getByRole('button',{name:'Maybe later'}).click();
  await expect(page.getByRole('combobox',{name:'Pickup',exact:true})).toHaveValue('Pickup pin');
  await expect(page.getByRole('combobox',{name:'Drop-off',exact:true})).toHaveValue('Drop-off pin');
});

test('the driver receives an updated navigation dialog when an active ride gains a passenger',async({page})=>{
  const fixture=await (await page.request.get('/api/v1/bootstrap')).json();
  await page.route('**/api/v1/bootstrap',route=>route.fulfill({json:{...fixture,mode:'pilot',managed:{open:true,canReview:false,canOperate:false},actor:{id:driverId,name:'Synthetic driver',verified:false}}}));
  await page.route('**/api/v1/me/notifications',route=>route.fulfill({json:[]}));
  await page.route('**/api/v1/managed/trips/'+tripId+'/location',route=>route.fulfill({json:{position:null}}));
  const points:Point[]=[[73.80,18.53],[73.83,18.53],[73.85,18.53]];
  const road={metres:5300,seconds:600,lines:[points],legs:[]};
  let confirmed=false;
  await page.route('**/api/v1/managed/trips/'+tripId,route=>{
    const bookings:ManagedBooking[]=[{id:sharingId,name:'New passenger',seats:1,state:confirmed?'confirmed':'pending',picked_up_at:null,passenger_member:true,
      meeting_segment:{pickup:points[1],dropoff:points[2],pickupDistance:0,dropoffDistance:0,sharedMetres:2000}}];
    const itinerary=buildDriverItinerary({pickup:points[0],dropoff:points[2],pickupLabel:'Original start',dropoffLabel:'Original destination',state:'active',route:road,bookings});
    return route.fulfill({json:{id:tripId,driver_id:driverId,is_driver:true,state:'active',pickup:'Original start',dropoff:'Original destination',pickup_point:points[0],dropoff_point:points[2],departure:new Date(Date.now()-20000).toISOString(),arrival:new Date(Date.now()+600000).toISOString(),seats:2,lines:road.lines,bookings,itinerary:{...itinerary,version:String(confirmed)}}});
  });
  await page.route('**/api/v1/commands/managed/accept',route=>{confirmed=true;return route.fulfill({json:{id:sharingId}});});
  await page.goto('/trip/'+tripId);
  await expect(page.getByRole('heading',{name:'Requests to join this journey'})).toBeVisible();
  await page.getByRole('button',{name:'Accept',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Your journey plan has been updated'});
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('Your original RideNSync route is preserved.')).toBeVisible();
  const url=new URL((await dialog.getByRole('link',{name:'Open Google Maps'}).getAttribute('href'))!);
  expect(url.searchParams.get('destination')).toBe('18.53,73.85');
  expect(url.searchParams.get('waypoints')).toBe('18.53,73.83');
});

test('My rides shows clear status and driver labels on mobile',async ({page})=>{
  const fixture=await (await page.request.get('/api/v1/bootstrap')).json();
  await page.route('**/api/v1/bootstrap',route=>route.fulfill({json:{...fixture,mode:'pilot',managed:{open:true,canReview:false,canOperate:false},
    actor:{id:driverId,name:'Test rider',verified:false}}}));
  await page.route('**/api/v1/me/notifications',route=>route.fulfill({json:[]}));
  const common={departure:new Date(Date.now()+7200000).toISOString(),dropoff:'Pune',seats:2,currency:'INR',fare_minor:5000};
  await page.route('**/api/v1/managed/my-trips',route=>route.fulfill({json:[
    {...common,id:tripId,pickup:'Driver active',is_driver:true,state:'active'},
    {...common,id:sharingId,pickup:'Passenger active',is_driver:false,state:'active',booking_state:'confirmed'},
    {...common,id:'41000000-0000-4000-8000-000000000003',pickup:'Completed ride',state:'completed',is_driver:true},
    {...common,id:'41000000-0000-4000-8000-000000000004',pickup:'Cancelled booking',state:'active',booking_state:'cancelled'},
    {...common,id:'41000000-0000-4000-8000-000000000005',pickup:'Cancelled ride',state:'cancelled',is_driver:true},
    {...common,id:'41000000-0000-4000-8000-000000000006',pickup:'Completed booking',state:'active',booking_state:'completed'},
  ]}));
  await page.setViewportSize({width:390,height:844});
  await page.goto('/my-rides');
  const row=(name:string)=>page.locator('.my-ride-row').filter({has:page.getByRole('heading',{name:name+' → Pune',exact:true})});
  await expect(row('Driver active').locator('.ride-status')).toHaveText(['Active','Driver']);
  await expect(row('Passenger active').locator('.ride-status')).toHaveText(['Active']);
  await expect(row('Completed ride').locator('.ride-status')).toHaveText(['Completed','Driver']);
  await expect(row('Cancelled booking').locator('.ride-status')).toHaveText(['Cancelled']);
  await expect(row('Cancelled ride').locator('.ride-status')).toHaveText(['Cancelled','Driver']);
  await expect(row('Completed booking').locator('.ride-status')).toHaveText(['Completed']);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
});

test('an unavailable ride link has a clear recovery on a signed-in mobile browser', async ({ page }) => {
  await page.setViewportSize({width:390,height:844});
  const fixture = await (await page.request.get('/api/v1/bootstrap')).json();
  await page.route('**/api/v1/bootstrap', route => route.fulfill({ json:{ ...fixture,mode:'pilot',roadPreview:true,
    managed:{open:true,canReview:false,canOperate:false},actor:{id:driverId,name:'Synthetic passenger',verified:false} } }));
  await page.route('**/api/v1/managed/trips/'+tripId,route=>route.fulfill({ status:404,json:{code:'NOT_FOUND',message:'This item is unavailable.'} }));
  await page.goto('/trip/'+tripId);
  await expect(page.getByRole('heading',{name:'Ride unavailable'})).toBeVisible();
  await page.getByRole('link',{name:'Find another ride'}).click();
  await expect(page.getByRole('heading',{name:'Find a ride'})).toBeVisible();
  await page.goto('/find?notice=ride-unavailable');
  await expect(page.getByText('You’re signed in. That ride is no longer available. Search for another ride below.')).toBeVisible();
});

test('visitors can reach the planner when ride bookings are closed', async ({ page }) => {
  await page.route('**/api/v1/bootstrap', async route => {
    const response = await route.fetch();
    await route.fulfill({ response,json:{ ...await response.json(),mode:'pilot',bookingsOpen:false,
      managed:{ open:false,canReview:false,canOperate:false },actor:null } });
  });
  await page.goto('/find');
  await expect(page.getByRole('heading', { name:'Bookings are currently closed' })).toBeVisible();
  await expect(page.getByRole('button', { name:'Search rides' })).toHaveCount(0);
  await page.getByRole('link', { name:'Open journey planner' }).click();
  await expect(page.getByRole('combobox', { name:'Pickup', exact:true })).toBeVisible();
  await page.goto('/offer/new');
  await expect(page.getByRole('link', { name:'Driver and vehicle verification' })).toHaveAttribute('href','/driver');
  await expect(page.getByRole('link', { name:'Open journey planner' })).toHaveAttribute('href','/journey/offer');
});

test('driver review request sends vehicle details and shows pending status', async ({ page }) => {
  await page.route('**/api/v1/bootstrap', async route => {
    const response = await route.fetch();
    await route.fulfill({ response,json:{ ...await response.json(),mode:'pilot',bookingsOpen:false,
      managed:{ open:false,canReview:false,canOperate:false },actor:{ id:driverId,name:'Test driver',verified:false } } });
  });
  let vehicle: object | null = null;
  await page.route('**/api/v1/managed/vehicle', route => route.fulfill({ body:JSON.stringify(vehicle),contentType:'application/json' }));
  await page.route('**/api/v1/commands/managed/submit-vehicle', route => {
    expect(route.request().postDataJSON()).toEqual({ vehicle:'Blue test car',plate:'MH12 TEST23',registrationRegion:'IN-MH',seats:2,vehicleType:'car',licenceName:'Test driver' });
    vehicle = { actor_id:driverId,vehicle:'Blue test car',plate:'MH12TEST23',seat_limit:2,state:'pending',revision:1,valid_until:null };
    return route.fulfill({ json:{ id:driverId } });
  });
  await page.goto('/driver');
  await page.getByLabel('Vehicle make, model and colour').fill('Blue test car');
  await page.getByLabel('Registration plate').fill('mh12 test23');
  await page.getByLabel('Plate issuing region').fill('IN-MH');
  await page.getByLabel('Passenger seats').fill('2');
  await page.getByRole('button',{name:'Save vehicle details'}).click();
  await expect(page.getByText('You can offer rides while your review is pending.',{exact:false})).toBeVisible();
  await expect(page.getByRole('link',{ name:'Offer a ride' })).toHaveAttribute('href','/offer/new');
  await page.route('**/api/v1/me/road-drafts', route => route.fulfill({ json:[] }));
  await page.getByRole('link',{ name:'Plan a ride and save a draft' }).click();
  await expect(page).toHaveURL(/\/journey\/offer$/);
  await expect(page.getByRole('button',{ name:'Save private draft' })).toBeVisible();
});

test('a pending driver can use GPS, preview the road automatically and publish their own seat price', async ({ page,context }) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({longitude:73.83,latitude:18.53,accuracy:10});
  await page.route('**/api/v1/bootstrap', async route => {
    const response = await route.fetch();
    await route.fulfill({ response,json:{ ...await response.json(),mode:'pilot',bookingsOpen:false,roadPreview:true,
      managed:{ open:true,canReview:false,canOperate:false },actor:{ id:driverId,name:'Test driver',verified:false } } });
  });
  await page.route('**/api/v1/managed/vehicle', route => route.fulfill({ json:{ actor_id:driverId,vehicle:'Blue test car',
    plate:'MH12TEST23',seat_limit:2,state:'pending',revision:1,valid_until:null } }));
  await page.route('**/api/v1/commands/managed/publish', route => {
    expect(route.request().postDataJSON()).toMatchObject({ pickup:{ label:'Current location',point:[73.83,18.53] },
      dropoff:{ label:'Drop-off pin',point:[73.85,18.54] },seats:1,community:null,country:'in',
      contribution:{currency:'INR',seatMinor:90000} });
    return route.fulfill({ json:{ id:tripId } });
  });
  await page.route('**/api/v1/managed/trips/' + tripId, route => route.fulfill({ json:{ id:tripId,driver_id:driverId,
    driver:'Test driver',is_driver:true,pickup:'Pickup pin',dropoff:'Drop-off pin',departure:new Date().toISOString(),
    arrival:new Date(Date.now()+600000).toISOString(),seats:1,bookings:[],state:'published',verification:'pending' } }));
  await page.route('**/api/v1/road/preview',route=>{
    expect(route.request().postDataJSON()).toEqual({origin:[73.83,18.53],destination:[73.85,18.54],departure:expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/)});
    return route.fulfill({json:{metres:3200,seconds:720,lines:[[[73.83,18.53],[73.84,18.535],[73.85,18.54]]],legs:[{metres:3200,seconds:720}]}});
  });
  await page.goto('/offer/new');
  await page.getByLabel('Search country').selectOption('in');
  await page.getByRole('button',{name:'Use current location'}).click();
  await expect(page.getByRole('combobox',{name:'Pickup',exact:true})).toHaveValue('Current location');
  for (const [label,lat,lon] of [['Drop-off','18.54','73.85']]) {
    await page.locator('.address-field').filter({has:page.getByRole('combobox',{name:label,exact:true})}).getByText('Enter coordinates',{exact:true}).click();
    await page.getByLabel(label + ' latitude').fill(lat);
    await page.getByLabel(label + ' longitude').fill(lon);
    await page.getByRole('button',{ name:'Set ' + label.toLowerCase(),exact:true }).click();
  }
  await expect(page.getByText('3.2 km',{exact:true})).toBeVisible();
  await expect(page.getByText('12 min driving',{exact:true})).toBeVisible();
  await page.getByLabel('Price per seat').fill('900');
  await page.getByRole('button',{ name:'Offer ride',exact:true }).click();
  await expect(page.getByText('Driver and vehicle review pending',{ exact:true })).toBeVisible();
});

test('homepage date browsing suggests the next available date and opens the ride', async ({ page }) => {
  await page.route('**/api/v1/bootstrap', async route => {
    const response = await route.fetch();
    await route.fulfill({ response,json:{ ...await response.json(),mode:'pilot',bookingsOpen:false,roadPreview:true,
      managed:{ open:true,canReview:false,canOperate:false },actor:{ id:driverId,name:'Test passenger',verified:false } } });
  });
  const ride = { id:tripId, driver:'Test ride owner',pickup:'Pune Station',dropoff:'Aundh',available:1,
    seats:2,departure:'2099-01-12T12:39:00Z',state:'published' };
  const earlier={...ride,id:sharingId,departure:'2099-01-08T12:39:00Z'};
  await page.route('**/api/v1/managed/search', route => {
    expect(route.request().postDataJSON()).toEqual({ date:'2099-01-10',timeZone:expect.any(String),seats:1,page:0,country:'in' });
    return route.fulfill({ json:{ rides:[],alternativeRides:[ride,earlier],more:false,partial:false } });
  });
  await page.route('**/api/v1/managed/trips/' + tripId, route => route.fulfill({ json:{ ...ride,driver_phone:'+919999000001',
    is_driver:false,pickup_point:[73.85,18.53],dropoff_point:[73.80,18.56],bookings:[{ id:sharingId,state:'confirmed',seats:1,picked_up_at:null }] } }));
  await page.goto('/');
  await page.getByLabel('Search country').selectOption('in');
  await expect(page.getByRole('button',{name:'Travel today'})).toHaveAttribute('aria-pressed','true');
  await page.getByLabel('Travel date').fill('2099-01-10');
  await expect(page.getByRole('button',{name:'Travel today'})).toHaveAttribute('aria-pressed','false');
  await page.getByRole('button',{ name:'Search rides' }).click();
  await expect(page.getByRole('heading',{ name:'Available rides',exact:true })).toBeVisible();
  await expect(page.getByRole('heading',{ name:'Rides on nearby dates' })).toBeVisible();
  await expect(page.getByText('No rides with 1 seat available on 2099-01-10.')).toBeVisible();
  await expect(page.getByText('2 days before',{exact:true})).toBeVisible();
  await expect(page.getByText('2 days after',{exact:true})).toBeVisible();
  await page.locator('.ride-row').filter({hasText:'2 days after'}).getByRole('link',{name:'See ride'}).click();
  await expect(page.getByRole('link',{ name:'Call driver' })).toHaveAttribute('href','tel:+919999000001');
  await page.getByRole('button',{name:'Navigate to pickup'}).click();
  const maps=new URL((await page.getByRole('link',{name:'Open Google Maps'}).getAttribute('href'))!);
  expect(maps.searchParams.get('destination')).toBe('18.53,73.85');
  await page.getByRole('button',{name:'Close',exact:true}).click();
  await expect(page.getByRole('button',{name:'Navigate to destination'})).toBeVisible();
});

test('a shared route shows alternate meeting pins and requests seats for that segment', async ({ page }) => {
  const fixture = await (await page.request.get('/api/v1/bootstrap')).json();
  await page.route('**/api/v1/bootstrap', route => route.fulfill({ json:{ ...fixture,mode:'pilot',roadPreview:true,
    managed:{ open:true,canReview:false,canOperate:false },actor:{ id:driverId,name:'Test passenger',verified:false } } }));
  const places = {
    Eureka:{ id:'eureka',label:'Eureka, California',point:[-124.16,40.8] },
    Chicago:{ id:'chicago',label:'Chicago, Illinois',point:[-87.63,41.88] },
  };
  await page.route('**/api/v1/road/places', route => route.fulfill({ json:[places[route.request().postDataJSON().text as keyof typeof places]] }));
  const ride = { id:tripId,driver:'Test driver',pickup:'San Francisco',dropoff:'Chicago',available:1,seats:2,
    departure:new Date(Date.now()+3600000).toISOString(),state:'published',currency:'USD',fare_minor:5000 };
  const pickup = [-122.42,37.77], dropoff = [-87.64,41.879];
  const requestedPins={pickup:places.Eureka.point,dropoff:places.Chicago.point};
  const match={pickup,dropoff,coveragePercent:90,pickupDistance:367000,dropoffDistance:850,sharedMetres:3600000,
    fareMinor:4663,requestedPins,dropoffWalk:{metres:1300,seconds:900}};
  let bookingState:string|null=null;
  await page.route('**/api/v1/managed/search', route => {
    expect(route.request().postDataJSON().pins).toEqual(requestedPins);
    return route.fulfill({ json:{ rides:[{ ...ride,match }],more:false,partial:false } });
  });
  await page.route('**/api/v1/managed/trips/'+tripId+'/meeting-plan',route=>{
    expect(route.request().postDataJSON()).toEqual({requested:requestedPins,proposed:{pickup,dropoff},seats:1});
    return route.fulfill({json:{match,token:'signed-meeting-plan'}});
  });
  await page.route('**/api/v1/managed/trips/' + tripId, route => route.fulfill({ json:{ ...ride,bookings:bookingState?[{
    id:sharingId,state:bookingState,seats:1,picked_up_at:null,meeting_segment:match,fare_minor:5000,fare_revision:1,fare_proposer:'passenger',
  }]:[] } }));
  await page.route('**/api/v1/commands/managed/request', route => { bookingState='pending'; return route.fulfill({ json:{ id:sharingId } }); });
  await page.goto('/find');
  await page.getByLabel('Search country').selectOption('us');
  for (const [field,query] of [['Pickup','Eureka'],['Drop-off','Chicago']] as const) {
    await page.getByRole('combobox',{ name:field }).fill(query);
    await page.getByRole('option',{ name:places[query].label }).click();
  }
  await page.getByRole('button',{ name:'Search rides' }).click();
  await expect(page.getByText('About 90% of your route',{ exact:false })).toBeVisible();
  await page.getByRole('link',{ name:'See ride' }).click();
  await expect(page.getByText('These alternative meeting points cover about 90%',{ exact:false })).toBeVisible();
  await expect(page.getByText('Drop-off pin · 1.3 km walk · 15 min')).toBeVisible();
  await page.getByLabel('Your offer per seat (USD)').fill('50');
  const sent = page.waitForRequest('**/api/v1/commands/managed/request');
  await page.getByRole('button',{ name:'Request seats' }).click();
  expect((await sent).postDataJSON()).toEqual({ id:tripId,seats:1,meetingPlan:'signed-meeting-plan',fareMinor:5000,journeyDate:expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/) });
  await expect(page.getByText('Booking pending')).toBeVisible();
  await expect(page.getByRole('button',{name:'Navigate to pickup'})).toHaveCount(0);
  await page.getByRole('link',{name:'Find more matching rides'}).click();
  await expect(page.getByRole('combobox',{name:'Pickup',exact:true})).toHaveValue(places.Eureka.label);
  await expect(page.getByRole('combobox',{name:'Drop-off',exact:true})).toHaveValue(places.Chicago.label);
  await page.goBack();
  bookingState='confirmed';
  await page.reload();
  await page.getByRole('button',{name:'Navigate to pickup'}).click();
  const pickupURL=new URL((await page.getByRole('link',{name:'Open Google Maps'}).getAttribute('href'))!);
  expect(pickupURL.searchParams.get('destination')).toBe('37.77,-122.42');
  expect(pickupURL.searchParams.get('origin')).toBeNull();
  expect(pickupURL.searchParams.get('travelmode')).toBeNull();
  await page.getByRole('button',{name:'Close',exact:true}).click();
  await page.getByRole('button',{name:'Navigate to destination'}).click();
  const destinationURL=new URL((await page.getByRole('link',{name:'Open Google Maps'}).getAttribute('href'))!);
  expect(destinationURL.searchParams.get('origin')).toBe('41.879,-87.64');
  expect(destinationURL.searchParams.get('destination')).toBe('41.88,-87.63');
});

test('a signed-in user is offered browser alerts and can manage them from Profile', async ({page})=>{
  await page.addInitScript(()=>{
    let permission:NotificationPermission='default';
    let requests=Number(sessionStorage.getItem('fixture-notification-requests')||0);
    Object.defineProperty(Notification,'permission',{get:()=>permission,configurable:true});
    Notification.requestPermission=async()=>{ requests++;sessionStorage.setItem('fixture-notification-requests',String(requests));permission=requests===1?'default':'granted'; return permission; };
  });
  const fixture=await (await page.request.get('/api/v1/bootstrap')).json();
  await page.route('**/api/v1/bootstrap',route=>route.fulfill({json:{...fixture,mode:'pilot',managed:{open:true,canReview:false,canOperate:false},
    actor:{id:driverId,name:'Synthetic passenger',verified:false}}}));
  await page.route('**/api/v1/me/notifications',route=>route.fulfill({json:[]}));
  await page.goto('/');
  await expect(page.getByRole('dialog',{name:'Never miss a ride request'})).toHaveCount(0);
  await page.goto('/?rideAlerts=setup');
  const prompt=page.getByRole('dialog',{name:'Never miss a ride request'});
  await expect(prompt).toBeVisible();
  await expect(prompt.getByText('Even while using Google Maps')).toBeVisible();
  expect(await page.evaluate(()=>sessionStorage.getItem('fixture-notification-requests'))).toBeNull();
  await expect.poll(()=>new URL(page.url()).searchParams.has('rideAlerts')).toBe(false);
  for(const width of [1440,390,320]){
    await page.setViewportSize({width,height:800});
    await expect(prompt.getByRole('button',{name:'Enable notifications'})).toBeVisible();
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
  }
  await prompt.getByRole('button',{name:'Maybe later'}).click();
  await expect(prompt).toHaveCount(0);
  expect(await page.evaluate(()=>sessionStorage.getItem('fixture-notification-requests'))).toBeNull();
  await page.reload();
  await expect(prompt).toHaveCount(0);
  await page.goto('/?rideAlerts=setup');
  await expect(prompt).toBeVisible();
  await prompt.getByRole('button',{name:'Enable notifications'}).click();
  await expect(prompt).toHaveCount(0);
  expect(await page.evaluate(()=>sessionStorage.getItem('fixture-notification-requests'))).toBe('1');
  await page.reload();
  await expect(page.getByRole('dialog',{name:'Never miss a ride request'})).toHaveCount(0);
  await page.setViewportSize({width:1440,height:800});
  await page.getByRole('link',{name:'Profile',exact:true}).click();
  await page.getByRole('button',{name:'Enable browser alerts'}).click();
  await expect(page.getByRole('button',{name:'Disable browser alerts'})).toBeVisible();
  await page.getByRole('button',{name:'Disable browser alerts'}).click();
  await expect(page.getByText('Browser alerts disabled for your account on this device.')).toBeVisible();
  await page.getByRole('button',{name:'Enable browser alerts'}).click();
  await expect(page.getByRole('button',{name:'Disable browser alerts'})).toBeVisible();
});

test('a passenger receives a live price offer and accepts the current per-seat amount', async ({ page,context }) => {
  await context.grantPermissions(['notifications']);
  await page.addInitScript(()=>{
    const notifications:string[]=[];
    Object.defineProperty(window,'testBrowserAlerts',{value:notifications});
    // Headless Chromium on Windows can report denied despite the test context grant.
    Object.defineProperty(Notification,'permission',{get:()=> 'granted',configurable:true});
    ServiceWorkerRegistration.prototype.showNotification=async (_title,options)=>{
      notifications.push(options?.body || '');
    };
  });
  const fixture=await (await page.request.get('/api/v1/bootstrap')).json();
  await page.route('**/api/v1/bootstrap',route=>route.fulfill({json:{...fixture,mode:'pilot',roadPreview:true,
    managed:{open:true,contributionsOpen:true,canReview:false,canOperate:false},
    actor:{id:driverId,name:'Synthetic passenger',verified:false}}}));
  let counter=false;
  let confirmed=false;
  const trip={ id:tripId,driver:'Synthetic driver',driver_id:sharingId,pickup:'Pune',dropoff:'Mumbai',
    departure:new Date(Date.now()+7200000).toISOString(),arrival:new Date(Date.now()+14400000).toISOString(),
    state:'published',seats:4,fare_minor:5000,currency:'INR',is_driver:false };
  await page.route('**/api/v1/managed/trips/'+tripId,route=>route.fulfill({json:{...trip,bookings:[{
    id:sharingId,name:'Synthetic passenger',seats:2,state:confirmed?'confirmed':'pending',picked_up_at:null,
    fare_minor:counter?4500:4000,fare_ceiling_minor:5000,fare_revision:counter?2:1,fare_proposer:counter?'driver':'passenger',
  }]}}));
  await page.route('**/api/v1/me/notifications',route=>route.fulfill({json:counter?[{
    event_id:'41000000-0000-4000-8000-000000000006',kind:'ManagedFareOffered',target_id:tripId,
    created_at:new Date().toISOString(),read_at:null,
  }]:[]}));
  await page.route('**/api/v1/commands/managed/accept-fare',route=>{
    expect(route.request().postDataJSON()).toEqual({id:sharingId,revision:2});
    confirmed=true;
    return route.fulfill({json:{id:sharingId}});
  });
  await page.goto('/trip/'+tripId);
  await expect(page.getByText('Waiting for a response')).toBeVisible();
  counter=true;
  await expect(page.getByText('A new seat price has been offered')).toBeVisible({timeout:12000});
  await expect(page.getByRole('button',{name:'Open ride'})).toBeVisible();
  await expect(page.getByRole('button',{name:'Accept offer'})).toBeVisible();
  await page.getByRole('button',{name:'Accept offer'}).click();
  await expect(page.getByText('Agreed price')).toBeVisible();
  await expect(page.getByText('Booking confirmed')).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>
    (window as Window & {testBrowserAlerts?:string[]}).testBrowserAlerts?.includes('A new seat price has been offered')),
  {timeout:10000}).toBe(true);
});

test('a managed driver automatically shares permitted GPS and can finish the ride from the browser', async ({ page, context }) => {
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ longitude:73.85,latitude:18.53,accuracy:18 });
  const fixture = await (await page.request.get('/api/v1/bootstrap')).json();
  await page.route('**/api/v1/bootstrap', route => route.fulfill({ json:{ ...fixture,mode:'pilot',bookingsOpen:false,
    managed:{ open:true,canReview:false,canOperate:false },
    actor:{ id:'10000000-0000-4000-8000-000000000002',name:'Synthetic managed driver',verified:false } } }));
  let state = 'published';
  let bookingState = 'confirmed';
  let sharing:string|null=null;
  const pickupPoint:Point=[73.85,18.53],dropoffPoint:Point=[73.86,18.54];
  const road={metres:1600,seconds:600,lines:[[pickupPoint,dropoffPoint]],legs:[{metres:1600,seconds:600}]};
  const ride = { id:tripId,driver_id:'10000000-0000-4000-8000-000000000002',driver:'Test driver',is_driver:true,
    pickup:'Approved pickup',dropoff:'Approved destination',departure:new Date(Date.now()+7200000).toISOString(),
    arrival:new Date(Date.now()+7800000).toISOString(),seats:1,vehicle_type:'car',country_code:'in',pickup_point:pickupPoint,dropoff_point:dropoffPoint,lines:road.lines };
  await page.route('**/api/v1/managed/trips/' + tripId, route => {
    const bookings:ManagedBooking[]=[{id:sharingId,name:'Test passenger',seats:1,state:bookingState,picked_up_at:ride.departure}];
    return route.fulfill({json:{...ride,state,sharing_id:sharing,bookings,itinerary:{...buildDriverItinerary({pickup:pickupPoint,dropoff:dropoffPoint,pickupLabel:ride.pickup,dropoffLabel:ride.dropoff,state,route:road,bookings}),version:state+bookingState}}});
  });
  await page.route('**/api/v1/managed/trips/' + tripId + '/location', async route => {
    if (route.request().method()==='POST') {
      const body=route.request().postDataJSON();
      expect(body).toMatchObject({sharingId,accuracy:18});
      expect([73.85,73.8501]).toContain(body.point[0]);
      expect(body.point[1]).toBe(18.53);
      return route.fulfill({ json:{ accepted:true } });
    }
    return route.fulfill({ json:{ position:null,lastUpdatedAt:new Date(Date.now()-120000).toISOString() } });
  });
  await page.route('**/api/v1/commands/managed/share-start', route => {sharing=sharingId;return route.fulfill({ json:{ id:tripId,sharingId } });});
  await page.route('**/api/v1/commands/managed/start', route => { state='active'; sharing=sharingId; return route.fulfill({ json:{ id:tripId,sharingId } }); });
  await page.route('**/api/v1/commands/managed/drop-off', route => {
    expect(route.request().postDataJSON()).toEqual({ id:sharingId });
    bookingState='completed';
    return route.fulfill({ json:{ id:sharingId } });
  });
  await page.route('**/api/v1/commands/managed/finish', route => { state='completed';sharing=null; return route.fulfill({ json:{ id:tripId } }); });
  await page.goto('/trip/' + tripId);
  const tracked = page.waitForRequest(request => request.url().endsWith('/location') && request.method()==='POST');
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button',{name:'Start ride',exact:true}).click();
  await tracked;
  await expect(page.getByRole('heading',{name:'Your journey is ready'})).toBeVisible();
  const initialMaps=new URL((await page.getByRole('link',{name:'Open Google Maps'}).getAttribute('href'))!);
  expect(initialMaps.searchParams.get('origin')).toBe('18.53,73.85');
  expect(initialMaps.searchParams.get('travelmode')).toBe('driving');
  await page.getByRole('button',{name:'Continue in RideNSync'}).click();
  await page.getByRole('button',{name:'Open Google Maps',exact:true}).click();
  await page.getByLabel('Navigation mode').selectOption('two-wheeler');
  expect(new URL((await page.getByRole('link',{name:'Open Google Maps'}).getAttribute('href'))!).searchParams.get('travelmode')).toBe('two-wheeler');
  await page.getByRole('button',{name:'Continue in RideNSync'}).click();
  await page.reload();
  await expect(page.getByRole('heading',{name:'Your journey is ready'})).toHaveCount(0);
  await page.getByRole('button',{name:'Open Google Maps',exact:true}).click();
  await expect(page.getByLabel('Navigation mode')).toHaveValue('two-wheeler');
  await page.getByRole('button',{name:'Continue in RideNSync'}).click();
  await expect(page.getByRole('button',{name:'Stop location sharing'})).toBeVisible();
  await expect(page.getByText(/Location update delayed · last received/)).toBeVisible();
  const recovered=page.waitForRequest(request=>request.url().endsWith('/location')&&request.method()==='POST');
  await page.reload();
  await recovered;
  await expect(page.getByRole('button',{name:'Stop location sharing'})).toBeVisible();
  await context.setOffline(true);
  const reconnected=page.waitForRequest(request=>request.url().endsWith('/location')&&request.method()==='POST');
  await context.setOffline(false);
  await context.setGeolocation({longitude:73.8501,latitude:18.53,accuracy:18});
  await page.evaluate(()=>window.dispatchEvent(new Event('online')));
  await reconnected;
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button',{name:'Mark dropped off'}).click();
  await expect(page.getByRole('heading',{name:'Other bookings'})).toBeVisible();
  const completedCard=page.locator('.driver-booking-card').filter({has:page.getByRole('heading',{name:'Test passenger'})});
  await expect(completedCard.getByText('completed',{exact:true})).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button',{name:'Finish ride'}).click();
  await expect(page.getByRole('button',{name:'Share my location'})).toHaveCount(0);
  await expect(page.locator('.page-title').getByText(/completed/)).toBeVisible();
});

test('driver navigation preserves all mobile stop sections and resumes from the updated itinerary',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  await page.addInitScript(()=>Object.defineProperty(navigator,'userAgent',{get:()=> 'Android Mobile'}));
  const fixture=await (await page.request.get('/api/v1/bootstrap')).json();
  await page.route('**/api/v1/bootstrap',route=>route.fulfill({json:{...fixture,mode:'pilot',managed:{open:true,canReview:false,canOperate:false},
    actor:{id:driverId,name:'Test driver',verified:false}}}));
  const points:Point[]=[[73.80,18.53],[73.81,18.53],[73.82,18.53],[73.83,18.53],[73.84,18.53],[73.85,18.53]];
  const road={metres:5300,seconds:600,lines:[points],legs:[{metres:5300,seconds:600}]};
  let finished=false;
  const now=new Date().toISOString();
  await page.route('**/api/v1/me/notifications',route=>route.fulfill({json:[]}));
  await page.route('**/api/v1/managed/trips/'+tripId+'/location',route=>route.fulfill({json:{position:null}}));
  await page.route('**/api/v1/managed/trips/'+tripId,route=>{
    const bookings:ManagedBooking[]=[{id:'p1',name:'Passenger A',seats:1,state:finished?'completed':'confirmed',picked_up_at:finished?now:null,
      meeting_segment:{pickup:points[1],dropoff:points[3],pickupDistance:0,dropoffDistance:0,sharedMetres:2000}},
      {id:'p2',name:'Passenger B',seats:1,state:finished?'completed':'confirmed',picked_up_at:finished?now:null,
        meeting_segment:{pickup:points[2],dropoff:points[4],pickupDistance:0,dropoffDistance:0,sharedMetres:2000}}];
    return route.fulfill({json:{id:tripId,driver_id:driverId,is_driver:true,driver:'Test driver',state:'active',seats:2,vehicle_type:'car',country_code:'in',
      pickup:'Original start',dropoff:'Original destination',pickup_point:points[0],dropoff_point:points[5],departure:now,arrival:new Date(Date.now()+600000).toISOString(),
      lines:road.lines,bookings,itinerary:{...buildDriverItinerary({pickup:points[0],dropoff:points[5],pickupLabel:'Original start',dropoffLabel:'Original destination',state:'active',route:road,bookings}),version:String(finished)}}});
  });
  await page.goto('/trip/'+tripId);
  await expect(page.getByRole('region',{name:'Full itinerary'})).toBeVisible();
  await expect(page.getByRole('heading',{name:'Other bookings'})).toBeVisible();
  await expect(page.locator('.driver-booking-card').filter({has:page.getByRole('heading',{name:'Passenger B'})})).toBeVisible();
  await page.getByRole('button',{name:'Open Google Maps',exact:true}).click();
  const first=page.getByRole('link',{name:'Open Google Maps'});
  const url=new URL((await first.getAttribute('href'))!);
  expect(url.searchParams.get('waypoints')?.split('|')).toHaveLength(3);
  expect(url.searchParams.get('destination')).toBe('18.53,73.84');
  await expect(page.getByText(/This section includes 4 stops/)).toBeVisible();
  await first.evaluate(element=>element.addEventListener('click',event=>event.preventDefault()));
  await first.click();
  finished=true;
  await page.reload();
  await expect(page.getByText('The next navigation section is ready.')).toBeVisible();
  await page.getByRole('button',{name:'Open Google Maps',exact:true}).click();
  const next=new URL((await page.getByRole('link',{name:'Open Google Maps'}).getAttribute('href'))!);
  expect(next.searchParams.get('destination')).toBe('18.53,73.85');
  expect(next.searchParams.get('waypoints')).toBeNull();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
});

test('driver can upload licence and registration without Aadhaar or waiting for approval',async({page},testInfo)=>{
  const fixture=await (await page.request.get('/api/v1/bootstrap')).json();
  await page.route('**/api/v1/bootstrap',route=>route.fulfill({json:{...fixture,mode:'pilot',managed:{open:true,canReview:false,canOperate:false},actor:{id:driverId,name:'Synthetic driver',verified:false}}}));
  await page.route('**/api/v1/me/notifications',route=>route.fulfill({json:[]}));
  await page.route('**/api/v1/managed/vehicle',route=>route.fulfill({json:{actor_id:driverId,vehicle:'Synthetic car',plate:'TEST01',seat_limit:2,state:'pending',revision:1,valid_until:null}}));
  const documents:Array<{id:string;kind:string;state:string}>=[];
  await page.route('**/api/v1/managed/documents',route=>route.fulfill({json:documents}));
  await page.route('**/api/v1/managed/documents/upload?*',route=>{
    const query=new URL(route.request().url()).searchParams;
    expect(query.get('consent')).toBe('true');
    expect(route.request().headers()['content-type']).toBe('application/octet-stream');
    const id=crypto.randomUUID();documents.push({id,kind:query.get('kind')!,state:'ready'});return route.fulfill({json:{id}});
  });
  await page.setViewportSize({width:390,height:844});await page.goto('/driver');
  const grid=page.locator('.document-grid');
  await expect(grid).toBeVisible();
  const checkbox=page.getByRole('heading',{name:'Driving licence',exact:true}).locator('..').getByRole('checkbox');
  const photoCard=page.getByRole('heading',{name:'Driver profile photo',exact:true}).locator('..');
  const selfieButton=photoCard.getByRole('button',{name:'Take a selfie'});
  const photoButton=photoCard.getByRole('button',{name:'Choose photo'});
  await expect(selfieButton).toHaveClass('primary');
  await expect(photoCard.getByRole('button',{name:'Upload photo'})).toBeDisabled();
  for(const width of [1440,768,320,390]){
    await page.setViewportSize({width,height:900});
    const columns=await grid.evaluate(element=>getComputedStyle(element).gridTemplateColumns.split(' ').length);
    expect(columns).toBe(width>730?2:1);
    const aligned=await checkbox.evaluate(element=>{
      const input=element.getBoundingClientRect(),text=element.nextElementSibling!.getBoundingClientRect();
      return input.left<text.left&&Math.abs(input.top-text.top)<8;
    });
    expect(aligned).toBe(true);
    const selfie=await selfieButton.boundingBox(),photo=await photoButton.boundingBox();
    expect(selfie!.x).toBeLessThan(photo!.x);
    expect(Math.abs(selfie!.y-photo!.y)).toBeLessThan(2);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
    if(width===1440||width===390)await page.screenshot({path:testInfo.outputPath('driver-documents-'+width+'.png'),fullPage:true});
  }
  const syntheticPhoto=await page.evaluate(()=>{const canvas=document.createElement('canvas');canvas.width=2;canvas.height=2;return canvas.toDataURL('image/png').split(',')[1];});
  await photoCard.locator('input[capture=user]').setInputFiles({name:'fixture-selfie.png',mimeType:'image/png',buffer:Buffer.from(syntheticPhoto,'base64')});
  await expect(photoCard.getByText('Selected: fixture-selfie.png')).toBeVisible();
  await photoCard.getByRole('checkbox').check();
  await photoCard.getByRole('button',{name:'Upload photo'}).click();
  await expect(photoCard.getByText('Uploaded for review')).toBeVisible();
  for(const title of ['Driving licence','Vehicle registration (RC)']){
    const section=page.getByRole('heading',{name:title,exact:true}).locator('..');
    await section.locator('input[type=file]').setInputFiles({name:'fixture.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\nSynthetic fixture\n%%EOF')});
    await section.getByRole('checkbox').check();await section.getByRole('button',{name:'Upload document'}).click();
    await expect(section.getByText('Uploaded for review')).toBeVisible();
  }
  await expect(page.getByRole('heading',{name:'Masked Aadhaar (optional)'})).toBeVisible();
  await expect(page.getByRole('link',{name:'Offer a ride',exact:true})).toHaveAttribute('href','/offer/new');
  await page.goto('/legal');await expect(page.getByRole('heading',{name:'Legal policies'})).toBeVisible();
  await page.getByRole('main').getByRole('link',{name:'Safety and driver verification'}).click();
  await expect(page.getByRole('heading',{name:'Safety and driver verification'})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
});

test('document review controls stay aligned on desktop and mobile',async({page})=>{
  const fixture=await (await page.request.get('/api/v1/bootstrap')).json();
  await page.route('**/api/v1/bootstrap',route=>route.fulfill({json:{...fixture,mode:'pilot',managed:{open:true,canReview:true,canOperate:false},actor:{id:'synthetic-reviewer',name:'Synthetic reviewer',verified:false,owner:true}}}));
  await page.route('**/api/v1/me/notifications',route=>route.fulfill({json:[]}));
  await page.route('**/api/v1/managed/verification-queue',route=>route.fulfill({json:[{actor_id:driverId,name:'Synthetic driver',vehicle:'Synthetic car',plate:'TEST01',seat_limit:2,state:'pending',revision:1,documents_version:2,valid_until:null}]}));
  await page.route('**/api/v1/managed/documents/review/'+driverId,route=>route.fulfill({json:[{id:'fixture-licence',kind:'licence',state:'ready'},{id:'fixture-aadhaar',kind:'aadhaar',state:'ready'}]}));
  await page.goto('/admin/drivers');
  await page.getByRole('heading',{name:'Synthetic driver · Synthetic car'}).click();
  await expect(page.getByRole('heading',{name:'Private submitted files'})).toBeVisible();
  await expect(page.getByRole('link',{name:'Download for review'})).toHaveCount(2);
  for(const width of [1440,390,320]){
    await page.setViewportSize({width,height:900});
    for(const checkbox of await page.locator('.reviewer-documents input[type=checkbox]').all()){
      expect(await checkbox.evaluate(element=>{const input=element.getBoundingClientRect(),text=element.nextElementSibling!.getBoundingClientRect();return input.left<text.left&&Math.abs(input.top-text.top)<8;})).toBe(true);
    }
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
  }
});

test('administrators can send a branded email and see the shared allowance from a narrow screen',async({page})=>{
  const fixture=await (await page.request.get('/api/v1/bootstrap')).json();
  const actor={id:driverId,name:'Synthetic admin',verified:false,owner:true};
  let remaining=2;
  await page.route('**/api/v1/bootstrap',route=>route.fulfill({json:{...fixture,mode:'pilot',managed:{open:true,canReview:true,canOperate:true},actor}}));
  await page.route('**/api/v1/me/notifications',route=>route.fulfill({json:[]}));
  await page.route('**/api/v1/admin/email',async route=>{
    if(route.request().method()==='POST'){
      expect(route.request().postDataJSON()).toEqual({recipient:'test@example.com',subject:'Ride update',body:'Your ride is ready.'});
      expect(route.request().headers()['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
      remaining--;
      await route.fulfill({json:{status:'accepted'}});
    }else await route.fulfill({json:{configured:true,limit:299,used:299-remaining,today:299-remaining,remaining,pending:0,awaiting_address:0,accepted:3,uncertain:0}});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto('/admin');
  await page.getByRole('navigation',{name:'Platform administration'}).getByRole('link',{name:'Messages'}).click();
  const centre=page.getByRole('region',{name:'Email centre'});
  await expect(centre.getByText('emails available now')).toBeVisible();
  await centre.getByLabel('Recipient email').fill('test@example.com');
  await centre.getByLabel('Subject').fill('Ride update');
  await centre.getByLabel('Message').fill('Your ride is ready.');
  await centre.getByRole('button',{name:'Send email'}).click();
  await expect(centre.getByText('Email accepted by Brevo for delivery.')).toBeVisible();
  await expect(centre.locator('.email-quota strong').first()).toHaveText('1');
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
});

test('empty route search saves an alert and expired alert can refill a fresh search',async({page})=>{
  const fixture=await (await page.request.get('/api/v1/bootstrap')).json();
  await page.route('**/api/v1/bootstrap',route=>route.fulfill({json:{...fixture,mode:'pilot',roadPreview:true,managed:{open:true,canReview:false,canOperate:false},actor:{id:driverId,name:'Synthetic rider',verified:false}}}));
  await page.route('**/api/v1/me/notifications',route=>route.fulfill({json:[]}));
  const places={Origin:{id:'origin',label:'Synthetic origin',point:[73.8,18.5]},Destination:{id:'destination',label:'Synthetic destination',point:[73.9,18.5]}};
  const alert={id:sharingId,date:new Date(Date.now()+86400000).toISOString().slice(0,10),timeZone:'UTC',country:'in',seats:1,pins:{pickup:places.Origin.point,dropoff:places.Destination.point},pickupLabel:places.Origin.label,dropoffLabel:places.Destination.label,expiresAt:new Date(Date.now()+3600000).toISOString()};
  await page.route('**/api/v1/road/places',route=>route.fulfill({json:[places[route.request().postDataJSON().text as keyof typeof places]]}));
  let saved=0;
  await page.route('**/api/v1/managed/search',route=>{
    const body=route.request().postDataJSON();
    if(body.remember){saved++;return route.fulfill({json:{rides:[],more:false,partial:false,alert}});}
    return route.fulfill({json:{rides:[],more:false,partial:false}});
  });
  await page.goto('/find');await page.getByLabel('Search country').selectOption('in');
  for(const [field,query] of [['Pickup','Origin'],['Drop-off','Destination']] as const){await page.getByRole('combobox',{name:field}).fill(query);await page.getByRole('option',{name:places[query].label}).click();}
  await page.getByLabel('Travel date').fill(alert.date);await page.getByRole('button',{name:'Search rides'}).click();
  await expect(page.getByText('Ride alert active')).toBeVisible();expect(saved).toBe(1);
  await page.goto('/find?notice=alert-expired&renew='+alert.id);await expect(page.getByText('Your ride alert has expired.',{exact:false})).toBeVisible();
  await expect(page.getByRole('combobox',{name:'Pickup'})).toHaveValue(places.Origin.label);await expect(page.getByRole('combobox',{name:'Drop-off'})).toHaveValue(places.Destination.label);
  expect(saved).toBe(1);await page.getByRole('button',{name:'Search rides'}).click();await expect(page.getByText('Ride alert active')).toBeVisible();expect(saved).toBe(2);
});

test('driver sees the shorter passenger journey and the original segment price before negotiating',async({page},testInfo)=>{
  const fixture=await (await page.request.get('/api/v1/bootstrap')).json();
  await page.route('**/api/v1/bootstrap',route=>route.fulfill({json:{...fixture,mode:'pilot',managed:{open:true,canReview:false,canOperate:false},actor:{id:driverId,name:'Synthetic driver',verified:false}}}));
  await page.route('**/api/v1/me/notifications',route=>route.fulfill({json:[]}));
  const ride={id:tripId,is_driver:true,driver_id:driverId,driver:'Synthetic driver',state:'published',pickup:'Pune',dropoff:'Nashik Road',departure:new Date(Date.now()+7200000).toISOString(),arrival:new Date(Date.now()+14400000).toISOString(),seats:3,currency:'INR',fare_minor:100000,route_metres:100000};
  let revision=1;
  await page.route('**/api/v1/managed/trips/'+tripId,route=>route.fulfill({json:{...ride,bookings:[{id:sharingId,name:'Synthetic passenger',seats:1,state:'pending',picked_up_at:null,segment_start_mm:10000000,segment_end_mm:24000000,fare_minor:revision===1?12000:13000,fare_ceiling_minor:14000,fare_revision:revision,fare_proposer:revision===1?'passenger':'driver',meeting_segment:{pickup:[73.8,18.5],dropoff:[73.9,18.6],pickupDistance:80,dropoffDistance:25,sharedMetres:14000,pickupLabel:'Pickup landmark',dropoffLabel:'Drop-off landmark'}}]}}));
  await page.route('**/api/v1/commands/managed/counter-fare',route=>{expect(route.request().postDataJSON()).toEqual({id:sharingId,revision:1,fareMinor:13000});revision=2;return route.fulfill({json:{id:sharingId}});});
  await page.goto('/trip/'+tripId);const card=page.locator('.driver-booking-card');
  await expect(card.getByText('14 km of your 100 km journey')).toBeVisible();
  await expect(card.getByText(/Shorter journey · Suggested.*140.*1,000.*full route/)).toBeVisible();
  await expect(card.getByText('Pickup landmark')).toBeVisible();await expect(card.getByText('Drop-off landmark')).toBeVisible();
  for(const width of [1440,390,320]){await page.setViewportSize({width,height:900});expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);if(width===1440||width===390)await page.screenshot({path:testInfo.outputPath('driver-request-'+width+'.png'),fullPage:true});}
  await card.getByRole('button',{name:'Counteroffer'}).click();await card.getByLabel('New price per seat').fill('130');await card.getByRole('button',{name:'Send counteroffer'}).click();await expect(card.getByText('Waiting for a response')).toBeVisible();
});

test('ride chat and concern entry are usable on mobile',async({page})=>{
  await page.setViewportSize({width:390,height:844});
  const fixture=await (await page.request.get('/api/v1/bootstrap')).json();
  await page.route('**/api/v1/bootstrap',route=>route.fulfill({json:{...fixture,mode:'pilot',managed:{open:true},support:{open:true,canReview:false,canConfigure:false},actor:{id:driverId,name:'Synthetic driver',verified:false}}}));
  await page.route('**/api/v1/me/notifications',route=>route.fulfill({json:[]}));
  await page.route('**/api/v1/managed/my-trips',route=>route.fulfill({json:[{id:tripId,pickup:'Pickup',dropoff:'Destination',departure:new Date(Date.now()+3600000).toISOString(),is_driver:true,state:'published',fare_minor:1000,seats:2}]}));
  await page.route('**/api/v1/safety/reports/me',route=>route.fulfill({json:[]}));
  const messages:{id:string;name:string;role:string;mine:boolean;body:string;created_at:string}[]=[];
  await page.route('**/api/v1/managed/trips/'+tripId+'/chat',route=>{
    if(route.request().method()==='POST'){messages.push({id:sharingId,name:'Synthetic driver',role:'driver',mine:true,body:route.request().postDataJSON().message,created_at:new Date().toISOString()});return route.fulfill({json:{id:sharingId}});}
    return route.fulfill({json:{messages,more:false}});
  });
  await page.goto('/my-rides');
  await page.getByRole('link',{name:'Ride chat'}).click();
  await page.getByRole('textbox',{name:'Message'}).fill('I am near the bus stop.');
  await page.getByRole('button',{name:'Send message'}).click();
  await expect(page.getByText('I am near the bus stop.')).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
  await page.goto('/my-rides');
  await page.getByRole('link',{name:'Report concern'}).click();
  await expect(page.getByLabel('Related ride')).toHaveValue(tripId);
  await expect(page.getByLabel('What happened?')).toBeVisible();
  await expect(page.getByLabel('Supporting evidence (optional)')).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
});

test('passenger and driver can submit completed ride ratings',async({page})=>{
  const fixture=await (await page.request.get('/api/v1/bootstrap')).json();
  let isDriver=false;
  await page.route('**/api/v1/bootstrap',route=>route.fulfill({json:{...fixture,mode:'pilot',managed:{open:true},actor:{id:driverId,name:'Synthetic participant',verified:false}}}));
  await page.route('**/api/v1/me/notifications',route=>route.fulfill({json:[]}));
  const given:{driver?:number;passenger?:number}={};
  await page.route('**/api/v1/managed/trips/'+tripId,route=>route.fulfill({json:{
    id:tripId,is_driver:isDriver,pickup:'Pune',dropoff:'Mumbai',driver:'Synthetic driver',driver_rating:4.8,driver_rating_count:6,
    departure:new Date(Date.now()-3600000).toISOString(),state:'completed',seats:2,
    bookings:[{id:sharingId,name:'Synthetic passenger',state:'completed',seats:1,picked_up_at:new Date(Date.now()-3600000).toISOString(),given_rating:isDriver?given.passenger:given.driver,passenger_rating:4.5,passenger_rating_count:2}]
  }}));
  await page.route('**/api/v1/managed/bookings/'+sharingId+'/rating',route=>{
    const rating=route.request().postDataJSON().rating;
    if(isDriver)given.passenger=rating;else given.driver=rating;
    return route.fulfill({json:{rating}});
  });
  await page.setViewportSize({width:390,height:844});
  await page.goto('/trip/'+tripId);
  await expect(page.getByText('Rate your driver')).toBeVisible();
  await expect(page.getByText('4.8',{exact:false}).first()).toBeVisible();
  await page.getByRole('button',{name:'5 out of 5 stars'}).click();
  await page.getByRole('button',{name:'Submit rating'}).click();
  await expect(page.getByText('Your rating for this driver')).toBeVisible();
  expect(given.driver).toBe(5);
  isDriver=true;
  await page.reload();
  await expect(page.getByText('Rate your passenger')).toBeVisible();
  await page.getByRole('button',{name:'4 out of 5 stars'}).click();
  await page.getByRole('button',{name:'Submit rating'}).click();
  await expect(page.getByText('Your rating for this passenger')).toBeVisible();
  expect(given.passenger).toBe(4);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(390);
});

test('concern submission with evidence and admin suspension/review operate through the interface',async({page})=>{
  const fixture=await (await page.request.get('/api/v1/bootstrap')).json();
  let owner=false,submitted=false,uploaded=false,suspended=false,reviewed=false,uploadAttempts=0;
  await page.route('**/api/v1/bootstrap',route=>route.fulfill({json:{...fixture,mode:'pilot',managed:{open:true,canReview:owner,canOperate:owner},support:{open:true,canReview:owner,canConfigure:owner},actor:{id:driverId,name:'Synthetic account',verified:false,owner}}}));
  await page.route('**/api/v1/me/notifications',route=>route.fulfill({json:[]}));
  await page.route('**/api/v1/managed/my-trips',route=>route.fulfill({json:[{id:tripId,pickup:'Pune',dropoff:'Mumbai',departure:new Date().toISOString(),is_driver:false,state:'completed'}]}));
  const report=()=>({id:sharingId,category:'other',summary:'Synthetic testing concern',reporter:'Synthetic passenger',driver_name:'Synthetic driver',driver_id:driverId,driver_suspended:suspended,created_at:new Date().toISOString(),closed_at:reviewed?new Date().toISOString():null,pickup:'Pune',dropoff:'Mumbai',evidence_id:uploaded?tripId:undefined,evidence_state:uploaded?'ready':undefined});
  await page.route('**/api/v1/safety/reports/me',route=>route.fulfill({json:submitted?[report()]:[]}));
  await page.route('**/api/v1/safety/reports',route=>{expect(route.request().postDataJSON()).toEqual({category:'other',summary:'Synthetic testing concern',managedTripId:tripId});submitted=true;return route.fulfill({json:{id:sharingId}});});
  await page.route('**/api/v1/safety/reports/'+sharingId+'/evidence',route=>{expect(route.request().headers()['content-type']).toBe('application/octet-stream');if(++uploadAttempts===1)return route.fulfill({status:503,json:{message:'Temporary storage failure'}});uploaded=true;return route.fulfill({json:{id:tripId}});});
  await page.goto('/safety?ride='+tripId);
  await page.getByLabel('Type of concern').selectOption('other');
  await page.getByLabel('What happened?').fill('Synthetic testing concern');
  await page.getByLabel('Supporting evidence (optional)').setInputFiles({name:'fixture.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\nSynthetic proof\n%%EOF')});
  await page.getByRole('button',{name:'Send report'}).click();
  await expect(page.getByText('Your report has been saved. Temporary storage failure')).toBeVisible();
  await expect(page.getByRole('button',{name:'Upload evidence',exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'Finish without evidence'}).click();
  await expect(page.getByLabel('What happened?')).toHaveValue('');
  await page.getByLabel('Add evidence').setInputFiles({name:'fixture.pdf',mimeType:'application/pdf',buffer:Buffer.from('%PDF-1.4\nSynthetic proof\n%%EOF')});
  await page.getByRole('button',{name:'Upload evidence',exact:true}).click();
  await expect(page.getByRole('link',{name:'Download evidence'})).toBeVisible();
  expect(uploaded).toBe(true);
  owner=true;
  await page.route('**/api/v1/admin/safety/reports?**',route=>{const status=new URL(route.request().url()).searchParams.get('status');return route.fulfill({json:status==='all'||(reviewed?status==='reviewed':status==='open')?[report()]:[]});});
  await page.route('**/api/v1/admin/safety/reports/'+sharingId+'/driver-access',route=>{suspended=route.request().postDataJSON().suspended;return route.fulfill({json:{suspended}});});
  await page.route('**/api/v1/admin/safety/reports/'+sharingId+'/close',route=>{reviewed=true;return route.fulfill({json:{id:sharingId}});});
  await page.goto('/admin');
  await page.getByRole('navigation',{name:'Platform administration'}).getByRole('link',{name:'Safety reports'}).click();
  await expect(page.getByText('Synthetic testing concern')).toBeVisible();
  await page.getByLabel('Reason for driver access change').fill('Synthetic investigation');
  page.once('dialog',dialog=>dialog.accept());
  await page.getByRole('button',{name:'Suspend driver access'}).click();
  await expect(page.getByRole('button',{name:'Restore driver access'})).toBeVisible();
  await page.getByLabel('Reason for driver access change').fill('Synthetic resolution');
  page.once('dialog',dialog=>dialog.accept());
  await page.getByRole('button',{name:'Restore driver access'}).click();
  await expect(page.getByRole('button',{name:'Suspend driver access'})).toBeVisible();
  await page.getByLabel('Resolution note').fill('Synthetic concern reviewed');
  await page.getByRole('button',{name:'Mark reviewed'}).click();
  await page.locator('.admin-queue-toolbar select').selectOption('reviewed');
  await expect(page.getByRole('article').getByText('Reviewed',{exact:true})).toBeVisible();
  expect(reviewed).toBe(true);
  for(const width of [1440,768,390]){await page.setViewportSize({width,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);}
});
