import { Link } from 'react-router-dom';
import { PageTitle } from './ui.tsx';

export const legalLinks=[['/terms','Terms of Service'],['/privacy','Privacy Policy'],['/community-guidelines','Community guidelines'],['/safety-and-verification','Safety and driver verification'],['/travel-expense-policy','Carpooling and travel expenses'],['/cancellation-and-refund-policy','Cancellation and refunds'],['/cookies-and-permissions','Cookies and permissions'],['/grievance','Grievance and support'],['/platform-disclaimer','Platform disclaimer']] as const;
export function LegalLinks(){return <nav className="legal-links" aria-label="Legal documents">{legalLinks.map(([path,title])=><Link className="text-link" key={path} to={path}>{title}</Link>)}</nav>;}
const policies:Record<string,{title:string;sections:[string,string][]}>={
  '/community-guidelines':{title:'Community guidelines',sections:[
    ['Respect other members','Carpooling works when members treat strangers and familiar community members with equal respect. Do not threaten, harass, discriminate, impersonate, stalk, solicit unwanted contact or share another person’s private information. Obtain permission before sharing photos or messages outside the platform.'],
    ['Community membership','Community owners and delegated administrators manage membership requests and invitations. They should use their permissions for community administration, apply consistent membership criteria, protect invitation codes and avoid collecting unnecessary identity information. Membership approval does not establish driver eligibility or safety.'],
    ['Rides and listings','Publish accurate routes, vehicle information, availability and proposed expenses. Do not create deceptive listings, cancel to evade an agreed obligation, misuse seat requests, or use the service for fraudulent or unlawful activity. Follow applicable transport rules.'],
    ['Reporting and review','Report concerns through the Safety Centre where available, or contact support. Include the relevant ride or community reference. We may investigate reports and take proportionate action within available operational controls. You can contact support to request reconsideration.']]},
  '/safety-and-verification':{title:'Safety and driver verification',sections:[
    ['Driver documents','Drivers may submit a driving licence, vehicle registration (RC) and a profile photo for review. Masked Aadhaar is optional. Review may also include insurance and other relevant evidence through the existing manual procedure. Uploading documents does not confirm authenticity, and pending drivers may publish rides under the existing marketplace rules.'],
    ['Before travelling','Check the driver’s name, submitted photo where available, vehicle details and registration. A pending or approved review status describes our review records. It does not guarantee identity, insurance coverage, driving ability, background screening or compliance with local law. Confirm a safe legal stopping point before beginning the journey.'],
    ['During a ride','Wear seat belts or appropriate helmets, follow road rules and avoid distracting drivers. Drivers should use navigation only when safe. Live location is an optional aid and can be stale or unavailable. Do not depend on an app for emergency response.'],
    ['Emergencies and concerns','If there is immediate danger, contact the local emergency services. In India, dial 112. For platform concerns, use the Safety Centre or contact support. The service does not provide emergency dispatch or guarantee continuous human monitoring.']]},
  '/travel-expense-policy':{title:'Carpooling and travel expenses',sections:[
    ['Shared journeys','RideNSync helps people with compatible travel plans coordinate spare seats, pickup points and drop-offs. Drivers should plan their own journeys independently and use carpooling only in ways permitted by applicable transport regulations. Do not use a private carpool listing as a substitute for any commercial transport licence that is legally required.'],
    ['Agreeing expenses','Drivers may list a per-seat amount and passengers may propose an alternative. The parties should agree contributions in line with applicable law before travel. The confirmed booking records the agreed amount. Neither a suggested amount nor an agreed price establishes that it is lawful for a particular jurisdiction or vehicle.'],
    ['Payments and platform membership','Ride expenses are arranged directly between drivers and passengers. Any platform subscription, when enabled, is separate and its price and renewal terms are shown before payment authorisation. The service does not promise a refund of money exchanged directly between participants.']]},
  '/cookies-and-permissions':{title:'Cookies and permissions',sections:[
    ['Essential storage','Secure session cookies support authentication, request security and session expiry. Local browser storage can remember journey selections, country preference, notification settings and navigation choices. Clearing stored data may require sign-in again or remove saved device preferences.'],
    ['Location and notifications','Location permission is used for current-location selection and active trip sharing. You can use manual address or coordinates instead of sharing your current position. Browser notification permission is optional and can be changed in device settings or Profile. Essential in-app booking updates remain available.'],
    ['Photos and files','File selection and photo capture are used when you submit driver documents or a profile photo. You decide which file to provide. You can revoke camera permission in your device settings and remove an uploaded file through driver verification.']]},
  '/grievance':{title:'Grievance and support',sections:[
    ['Contact us','For support, privacy requests, complaints or review appeals, email ridensyncofficial@gmail.com. For ride-specific issues include the booking reference, the issue and a way to respond. Do not send passwords, one-time codes or unmasked identity documents by email.'],
    ['Safety and dispute handling','Use the available Safety Centre to submit a safety report. In an emergency contact local emergency services immediately. We will review complaints subject to applicable legal obligations and available operational processes. You may also approach competent authorities and consumer forums.'],
    ['Privacy rights','You may request access, correction, deletion or withdrawal of optional processing consent by contacting support. We may need to establish your identity and retain information where permitted or required by law, including to resolve disputes and protect others’ rights.']]},
  '/platform-disclaimer':{title:'Platform disclaimer',sections:[
    ['Platform role','RideNSync provides technology for independently planned, community-oriented carpool coordination. Participants are responsible for their conduct, travel choices and applicable obligations. The platform makes no representation of a regulatory exemption or licence unless expressly documented.'],
    ['Service information','Addresses, route calculations, matching results, walking estimates, live location and traffic estimates may be inaccurate or delayed. Confirm actual conditions and do not rely solely on the service for safety-critical decisions.'],
    ['Liability and rights','To the extent permitted by law, RideNSync is not responsible for losses caused solely by independent participant conduct or circumstances outside its reasonable control. Nothing in this notice excludes liability that cannot lawfully be excluded, limits mandatory consumer or privacy rights, or prevents a lawful complaint or claim.']]},
};
export function LegalPage({path}:{path:string}) {
  const policy=policies[path];
  return <><PageTitle title={policy?.title??'Legal and privacy'} description="RideNSync · Policy information"/>
    <article className="panel list-stack policy-document"><p>Last updated 21 December 2026</p>
      {policy?<><nav className="legal-links" aria-label="Contents">{policy.sections.map(([heading],index)=><a key={heading} href={'#section-'+index}>{heading}</a>)}</nav>
        {policy.sections.map(([heading,content],index)=><section id={'section-'+index} key={heading}><h2>{heading}</h2><p>{content}</p></section>)}
        {path==='/grievance'&&<a className="text-link" href="mailto:ridensyncofficial@gmail.com">Email support</a>}
        <Link className="text-link" to="/legal">All legal documents</Link></>:<><p>Read our policies for account use, privacy, community participation, safer journeys and complaints.</p><LegalLinks/></>}
    </article></>;
}
export function isLegalPage(path:string){return path==='/legal'||Object.hasOwn(policies,path);}
