import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { defineConfig, type Plugin } from 'vite';
import { Privacy } from './src/privacy.tsx';

function publicPages():Plugin {
  let outputDir:string;
  return {
    name:'ridensync-public-pages',
    apply:'build',
    configResolved(config){outputDir=resolve(config.root,config.build.outDir);},
    async closeBundle(){
      const index=await readFile(resolve(outputDir,'index.html'),'utf8');
      const home=index
        .replace('<title>RideNSync — Share your journey</title>','<title>RideNSync — Community Carpooling &amp; Shared Route Rides</title>')
        .replace(/<meta name="description" content="[^"]*"\s*\/?\s*>/,'<meta name="description" content="RideNSync is a community-focused carpooling platform—match along your exact road route, share commutes and intercity trips with verified members, and save together.">')
        .replace('</head>',[
          '<meta name="robots" content="index, follow, max-snippet:-1, max-image-preview:large">',
          '<link rel="canonical" href="https://ridensync.in/">',
          '<meta property="og:site_name" content="RideNSync">',
          '<meta property="og:title" content="RideNSync — Community Carpooling &amp; Shared Route Rides">',
          '<meta property="og:description" content="Share daily commutes and intercity journeys with trusted communities. Intelligent route-overlap matching, verified members, and fair seat sharing.">',
          '<meta property="og:url" content="https://ridensync.in/">',
          '<meta property="og:image" content="https://ridensync.in/ridensync.png">',
          '<script type="application/ld+json">{"@context":"https://schema.org","@type":"WebSite","name":"RideNSync","url":"https://ridensync.in/"}</script>',
          '</head>'
        ].join('\n'))
        .replace('</body>','<noscript><main class="wrap main"><h1>RideNSync — Community Carpooling</h1><p>Share daily commutes and intercity journeys with verified community members along your exact road route. Enable JavaScript to find or offer a ride.</p><p><a href="/about-us">About RideNSync</a> · <a href="/privacy">Privacy Policy</a> · <a href="/terms">Terms of Service</a> · <a href="/contact-us">Contact us</a></p></main></noscript></body>');
      await writeFile(resolve(outputDir,'home.html'),home);
      const page=renderToStaticMarkup(createElement(StaticRouter,{location:'/privacy'},
        createElement('div',{id:'root'},
          createElement('header',{className:'site-header'},
            createElement('div',{className:'wrap header-inner'},
              createElement('a',{className:'brand',href:'/'},'RideNSync'))),
          createElement('main',{className:'wrap main',id:'main-content'},createElement(Privacy)),
          createElement('footer',{className:'wrap site-footer'},
            createElement('a',{href:'/'},'RideNSync'),
            createElement('a',{href:'/terms'},'Terms of Service'),
            createElement('a',{href:'/contact-us'},'Contact us')))));
      const html=index.replace('<title>RideNSync — Share your journey</title>','<title>Privacy Policy | RideNSync</title>')
        .replace(/<meta name="description" content="[^"]*"\s*\/?\s*>/,'<meta name="description" content="How RideNSync accesses, uses, stores and shares personal and Google account information.">')
        .replace('</head>','<link rel="canonical" href="https://ridensync.in/privacy"></head>')
        .replace(/<body>[\s\S]*<\/body>/,'<body>'+page+'</body>');
      if(!html.includes('Google account data and sign-in'))throw new Error('The public privacy page could not be generated.');
      await writeFile(resolve(outputDir,'privacy.html'),html);
    },
  };
}

export default defineConfig({
  plugins:[publicPages()],
  server: { host: '127.0.0.1', port: 5173, strictPort: true, proxy: { '/api': 'http://127.0.0.1:4310' } },
  build: { target: 'es2022' }
});
