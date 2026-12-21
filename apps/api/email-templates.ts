const escape=(value:string)=>value.replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]!));
const navy='#19144e',gold='#f3ba41';
type Content={subject:string;html:string;text:string};

function frame(origin:string,content:string) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f1f2f7;color:#25243a;font-family:Arial,Helvetica,sans-serif;">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f1f2f7"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width:600px;background:#fff;border-radius:18px;overflow:hidden;text-align:left">
<tr><td style="background:${navy};padding:24px 28px;border-bottom:4px solid ${gold}"><table role="presentation" cellspacing="0" cellpadding="0"><tr><td style="background:white;border-radius:9px;padding:5px"><img src="${escape(origin)}/ridensync-icon.png" alt="" width="42" height="42" style="display:block;border:0"></td><td style="padding-left:12px;color:#fff;font-size:23px;font-weight:bold">RideNSync</td></tr></table></td></tr>
<tr><td style="padding:30px 28px;font-size:15px;line-height:1.7">${content}</td></tr>
<tr><td style="background:#f7f7fa;padding:22px 28px;color:#666478;font-size:12px;line-height:1.7">Sent by RideNSync · <a href="${escape(origin)}/contact-us" style="color:${navy}">Contact us</a> · <a href="${escape(origin)}/privacy" style="color:${navy}">Privacy</a><br>Questions? We're here at ridensyncofficial@gmail.com.</td></tr></table></td></tr></table></body></html>`;
}

function button(origin:string,path:string,label:string) {
  return `<a href="${escape(origin+path)}" style="display:inline-block;background:${navy};color:white;border-radius:9px;text-decoration:none;padding:12px 20px;font-size:15px;font-weight:bold">${escape(label)} &rarr;</a>`;
}

export function welcomeEmail(origin:string,name:string):Content {
  const first=name.trim().split(/\s+/)[0]||'there';
  const sections=[
    ['01','Find a ride','Choose your pickup, destination and travel date. See journeys going your way, including rides already underway when your pickup is still ahead. Save a ride alert if you cannot find a match.','/find','Find rides'],
    ['02','Offer your journey','Already travelling somewhere? Share available seats, review passenger requests and coordinate stops along your route. Add your vehicle and documents for verification.','/offer/new','Offer a ride'],
    ['03','Travel together, with confidence','Use My rides to track requests, agree on pickup points and seat prices, chat with your travel companions and open directions in Google Maps.','/my-rides','Open My rides'],
    ['04','Plan ahead','Preview your route, explore meeting points and save a journey for later.','/journey','Open journey planner'],
    ['05','Find your people','Join communities for shared journeys and use your inbox to keep up with ride requests and updates. Enable ride notifications in your profile to stay informed on supported devices.','/communities','Explore communities'],
  ];
  const cards=sections.map(([number,title,description,path,label])=>`<tr><td style="padding:16px 0;border-bottom:1px solid #ecebf2"><table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td valign="top" width="46"><span style="display:inline-block;background:#fff3d7;color:${navy};font-weight:bold;border-radius:8px;padding:7px 9px">${number}</span></td><td valign="top"><h3 style="margin:0;color:${navy};font-size:17px">${title}</h3><p style="margin:5px 0 9px">${description}</p><a href="${escape(origin+path)}" style="color:${navy};font-weight:bold">${label} &rarr;</a></td></tr></table></td></tr>`).join('');
  const html=frame(origin,`<p style="color:${navy};font-weight:bold;margin:0 0 8px">Hey ${escape(first)},</p><h1 style="font-size:30px;line-height:1.2;color:${navy};margin:0 0 16px">Good to have you on board.</h1><p>Every day, people travel in the same direction with empty seats beside them. We built RideNSync to make it easier to find one another, share a journey and make those seats count.</p><p>Whether you're looking for a ride or already have one planned, here's how to get started.</p><table role="presentation" width="100%" cellspacing="0" cellpadding="0">${cards}</table><p style="margin:24px 0 12px">${button(origin,'/','Explore RideNSync')}</p><p>Take a look around. Your profile, <a href="${escape(origin)}/safety" style="color:${navy}">Safety centre</a> and <a href="${escape(origin)}/subscription" style="color:${navy}">membership settings</a> are always available when you need them.</p><p>Thanks for being here. See you on the road!<br><strong>The RideNSync team</strong></p>`);
  return {subject:'Welcome to RideNSync — let’s share the road',html,text:`Hey ${first},\n\nGood to have you on board. We built RideNSync to help people travelling in the same direction find one another and share a journey.\n\n${sections.map(([,title,description,path])=>`${title}\n${description}\n${origin+path}`).join('\n\n')}\n\nSee you on the road!\nThe RideNSync team\n${origin}/contact-us`};
}

export function manualEmail(origin:string,subject:string,body:string):Content {
  const paragraphs=body.split(/\n\s*\n/).map(paragraph=>`<p style="margin:0 0 16px;overflow-wrap:anywhere">${escape(paragraph).replace(/\n/g,'<br>')}</p>`).join('');
  return {subject,html:frame(origin,paragraphs),text:body};
}
