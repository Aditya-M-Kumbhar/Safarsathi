import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom';
import { defineConfig, type Plugin } from 'vite';
import { Privacy } from './src/privacy.tsx';

function publicPrivacyPage():Plugin {
  let outputDir:string;
  return {
    name:'ridensync-public-privacy',
    apply:'build',
    configResolved(config){outputDir=resolve(config.root,config.build.outDir);},
    async closeBundle(){
      const index=await readFile(resolve(outputDir,'index.html'),'utf8');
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
        .replace(/<body>[\s\S]*<\/body>/,'<body>'+page+'</body>');
      if(!html.includes('Google account data and sign-in'))throw new Error('The public privacy page could not be generated.');
      await writeFile(resolve(outputDir,'privacy.html'),html);
    },
  };
}

export default defineConfig({
  plugins:[publicPrivacyPage()],
  server: { host: '127.0.0.1', port: 5173, strictPort: true, proxy: { '/api': 'http://127.0.0.1:4310' } },
  build: { target: 'es2022' }
});
