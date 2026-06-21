export default async function handler(req, res) {
    // CORS
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }

    if (req.method !== 'POST') {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    // Token dari environment variable (AMAN)
    const VERCEL_TOKEN = process.env.VERCEL_TOKEN;
    
    if (!VERCEL_TOKEN) {
        return res.status(500).json({ error: 'Token tidak dikonfigurasi di server' });
    }

    try {
        const { appName, targetURL, iconURL, themeColor } = req.body;

        // Validasi
        if (!appName || !targetURL) {
            return res.status(400).json({ 
                success: false,
                error: 'appName dan targetURL wajib diisi' 
            });
        }

        // Sanitize appName
        const sanitizedName = appName
            .toLowerCase()
            .replace(/[^a-z0-9]/g, '-')
            .replace(/-+/g, '-')
            .replace(/^-|-$/g, '');
        
        const projectName = `nanzzpwa-${sanitizedName}`;
        const finalURL = targetURL.startsWith('http') ? targetURL : `https://${targetURL}`;
        const finalIcon = iconURL || 'https://cdn-icons-png.flaticon.com/512/1828/1828911.png';
        const finalColor = themeColor || '#6366f1';
        const finalAppName = appName.replace(/"/g, '\\"').replace(/\n/g, ' ');

        console.log(`🚀 Starting deploy: ${projectName}`);

        // Generate PWA HTML
        const pwaHTML = generatePWAHTML(finalAppName, finalURL, finalIcon, finalColor);

        // Upload file sebagai deployment
        const deployResult = await deployToVercel(
            VERCEL_TOKEN, 
            projectName, 
            pwaHTML, 
            finalAppName
        );

        return res.status(200).json({
            success: true,
            projectName: projectName,
            pwaURL: `https://${projectName}.vercel.app`,
            deployURL: deployResult.url,
            message: `✅ PWA berhasil dideploy!`
        });

    } catch (error) {
        console.error('Deploy error:', error);
        return res.status(500).json({
            success: false,
            error: error.message || 'Terjadi kesalahan saat deploy'
        });
    }
}

async function deployToVercel(token, projectName, htmlContent, appName) {
    // 1. Cek apakah project sudah ada
    console.log(`📋 Checking project: ${projectName}`);
    
    const checkRes = await fetch(`https://api.vercel.com/v9/projects/${projectName}`, {
        headers: { 'Authorization': `Bearer ${token}` }
    });

    let projectId;

    if (checkRes.ok) {
        const project = await checkRes.json();
        projectId = project.id;
        console.log(`✅ Project exists: ${projectId}`);
    } else if (checkRes.status === 404) {
        // 2. Buat project baru
        console.log(`🆕 Creating new project: ${projectName}`);
        
        const createRes = await fetch('https://api.vercel.com/v9/projects', {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${token}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({
                name: projectName,
                framework: null,
                buildCommand: '',
                outputDirectory: '',
                publicSource: false,
                gitRepository: {
                    type: 'custom',
                    repo: 'custom'
                }
            })
        });

        if (!createRes.ok) {
            const err = await createRes.json();
            throw new Error(`Gagal buat project: ${JSON.stringify(err)}`);
        }

        const project = await createRes.json();
        projectId = project.id;
        console.log(`✅ Project created: ${projectId}`);
    } else {
        const err = await checkRes.json();
        throw new Error(`Gagal cek project: ${JSON.stringify(err)}`);
    }

    // 3. Upload file
    console.log(`📤 Uploading file...`);
    
    const fileBuffer = Buffer.from(htmlContent, 'utf-8');
    const fileBase64 = fileBuffer.toString('base64');
    const fileSha = await sha1(fileBuffer);
    const fileSize = fileBuffer.length;

    // Upload file ke Vercel
    const uploadRes = await fetch('https://api.vercel.com/v2/now/files', {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify({
            file: {
                name: 'index.html',
                size: fileSize,
                data: fileBase64,
                sha: fileSha
            }
        })
    });

    if (!uploadRes.ok) {
        const err = await uploadRes.json();
        throw new Error(`Gagal upload: ${JSON.stringify(err)}`);
    }

    const uploadData = await uploadRes.json();
    console.log(`✅ File uploaded: ${uploadData.sha || uploadData.uid}`);

    // 4. Buat deployment
    console.log(`🚀 Creating deployment...`);
    
    const deployBody = {
        name: projectName,
        project: projectId,
        target: 'production',
        files: [
            {
                file: 'index.html',
                sha: uploadData.sha || fileSha,
                size: fileSize
            }
        ],
        projectSettings: {
            framework: null,
            buildCommand: '',
            outputDirectory: '',
            devCommand: '',
            installCommand: ''
        }
    };

    const deployRes = await fetch('https://api.vercel.com/v13/deployments', {
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${token}`,
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(deployBody)
    });

    if (!deployRes.ok) {
        const err = await deployRes.json();
        throw new Error(`Gagal deploy: ${JSON.stringify(err)}`);
    }

    const deployData = await deployRes.json();
    console.log(`✅ Deployment created: ${deployData.id}`);

    // 5. Polling status deployment
    const deployUrl = await pollDeployment(token, deployData.id);
    
    // 6. Assign domain (opsional, Vercel auto-assign)
    console.log(`🌐 PWA URL: https://${projectName}.vercel.app`);
    
    return {
        id: deployData.id,
        url: deployUrl
    };
}

async function pollDeployment(token, deploymentId) {
    let attempts = 0;
    const maxAttempts = 30;

    while (attempts < maxAttempts) {
        const res = await fetch(`https://api.vercel.com/v13/deployments/${deploymentId}`, {
            headers: { 'Authorization': `Bearer ${token}` }
        });

        if (res.ok) {
            const data = await res.json();
            
            if (data.readyState === 'READY') {
                console.log(`✅ Deployment ready!`);
                return `https://${data.url}`;
            }
            
            if (data.readyState === 'ERROR') {
                throw new Error(`Deployment error: ${JSON.stringify(data)}`);
            }
            
            console.log(`⏳ Status: ${data.readyState} (${attempts + 1}/${maxAttempts})`);
        }

        await new Promise(resolve => setTimeout(resolve, 2000));
        attempts++;
    }

    throw new Error('Deployment timeout - coba lagi nanti');
}

async function sha1(buffer) {
    const crypto = await import('crypto');
    const hash = crypto.createHash('sha1');
    hash.update(buffer);
    return hash.digest('hex');
}

function generatePWAHTML(appName, targetURL, iconURL, themeColor) {
    return `<!DOCTYPE html>
<html lang="id">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0, user-scalable=no">
    <title>${appName}</title>
    <meta name="theme-color" content="${themeColor}">
    <meta name="apple-mobile-web-app-capable" content="yes">
    <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
    <meta name="apple-mobile-web-app-title" content="${appName}">
    <link rel="apple-touch-icon" href="${iconURL}">
    
    <script>
        const m={
            name:"${appName}",
            short_name:"${appName.length > 12 ? appName.substring(0,12) : appName}",
            description:"${appName} - PWA",
            start_url:location.href,
            display:"standalone",
            background_color:"#0f172a",
            theme_color:"${themeColor}",
            orientation:"any",
            icons:[{src:"${iconURL}",sizes:"512x512",type:"image/png",purpose:"any maskable"}]
        };
        const b=new Blob([JSON.stringify(m)],{type:"application/json"});
        const l=document.createElement("link");
        l.rel="manifest";l.href=URL.createObjectURL(b);
        document.head.appendChild(l);
    </script>
    
    <style>
        *{margin:0;padding:0;box-sizing:border-box}
        body{
            font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;
            background:#0f172a;height:100vh;height:100dvh;
            overflow:hidden;display:flex;flex-direction:column;color:#e2e8f0
        }
        .tb{
            background:#1e293b;padding:10px 16px;display:flex;
            align-items:center;gap:12px;border-bottom:1px solid #334155;
            padding-top:max(10px,env(safe-area-inset-top))
        }
        .tb img{width:36px;height:36px;border-radius:10px;object-fit:cover}
        .tb span{font-weight:700;font-size:16px;flex:1}
        .fc{flex:1;position:relative;background:#000}
        .fc iframe{width:100%;height:100%;border:none;background:#fff}
        .ld{
            position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);
            width:48px;height:48px;border:4px solid rgba(255,255,255,.2);
            border-top-color:${themeColor};border-radius:50%;
            animation:s .8s linear infinite;display:none;z-index:10
        }
        .ld.a{display:block}
        @keyframes s{to{transform:translate(-50%,-50%) rotate(360deg)}}
        .bn{
            background:#1e293b;padding:8px 16px;display:flex;
            gap:8px;justify-content:center;border-top:1px solid #334155;
            padding-bottom:max(8px,env(safe-area-inset-bottom))
        }
        .nb{
            width:44px;height:44px;border-radius:12px;background:#0f172a;
            border:1px solid #334155;color:#e2e8f0;font-size:18px;
            cursor:pointer;display:flex;align-items:center;justify-content:center
        }
        .nb:active{background:${themeColor};border-color:${themeColor};transform:scale(.9)}
        .po{
            position:fixed;inset:0;background:rgba(0,0,0,.85);
            backdrop-filter:blur(10px);display:flex;align-items:center;
            justify-content:center;z-index:1000;opacity:0;pointer-events:none;transition:.3s
        }
        .po.s{opacity:1;pointer-events:all}
        .pp{
            background:#1e293b;border-radius:24px;padding:32px 24px;
            text-align:center;max-width:340px;width:90%;border:1px solid #334155;
            transform:scale(.9);transition:.3s
        }
        .po.s .pp{transform:scale(1)}
        .pi{font-size:72px;margin-bottom:16px;animation:b 1s infinite}
        @keyframes b{0%,100%{transform:translateY(0)}50%{transform:translateY(-10px)}}
        .pp h3{font-size:22px;margin-bottom:8px}
        .pp p{color:#94a3b8;font-size:14px;margin-bottom:24px;line-height:1.5}
        .bi{
            width:100%;padding:14px;background:${themeColor};color:#fff;
            border:none;border-radius:25px;font-weight:700;font-size:16px;
            cursor:pointer;margin-bottom:10px;box-shadow:0 4px 20px rgba(0,0,0,.3)
        }
        .bi:active{filter:brightness(.9);transform:scale(.96)}
        .bl{
            width:100%;padding:12px;background:0 0;color:#94a3b8;
            border:1px solid #334155;border-radius:25px;font-size:14px;cursor:pointer
        }
        .fab{
            position:fixed;bottom:100px;right:20px;width:56px;height:56px;
            background:${themeColor};border:none;border-radius:50%;
            font-size:28px;color:#fff;cursor:pointer;z-index:500;
            display:none;box-shadow:0 4px 20px rgba(0,0,0,.4);animation:p 2s infinite
        }
        .fab.s{display:flex;align-items:center;justify-content:center}
        @keyframes p{0%{box-shadow:0 0 0 0 rgba(0,0,0,.5)}70%{box-shadow:0 0 0 20px rgba(0,0,0,0)}100%{box-shadow:0 0 0 0 rgba(0,0,0,0)}}
        .to{
            position:fixed;bottom:24px;left:50%;transform:translateX(-50%);
            background:#1e293b;color:#e2e8f0;padding:12px 24px;border-radius:25px;
            font-size:13px;z-index:2000;opacity:0;pointer-events:none;transition:.3s;border:1px solid #334155
        }
        .to.s{opacity:1}
    </style>
</head>
<body>
    <div class="tb">
        <img src="${iconURL}" alt="${appName}" onerror="this.src='https://cdn-icons-png.flaticon.com/512/1828/1828911.png'">
        <span>${appName}</span>
    </div>
    <div class="fc">
        <div class="ld" id="ld"></div>
        <iframe id="wf" src="${targetURL}" sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-top-navigation"></iframe>
    </div>
    <div class="bn">
        <button class="nb" onclick="try{document.getElementById('wf').contentWindow.history.back()}catch(e){}">⬅️</button>
        <button class="nb" onclick="document.getElementById('ld').classList.add('a');document.getElementById('wf').src=document.getElementById('wf').src">🔄</button>
        <button class="nb" onclick="document.getElementById('ld').classList.add('a');document.getElementById('wf').src='${targetURL}'">🏠</button>
    </div>
    <div class="po" id="po">
        <div class="pp">
            <div class="pi">📱</div>
            <h3>Install ${appName}</h3>
            <p>Tambahkan ke Home Screen untuk akses cepat!</p>
            <button class="bi" id="bi">✨ Install Sekarang</button>
            <button class="bl" id="bl">Nanti Saja</button>
        </div>
    </div>
    <button class="fab" id="fab">📲</button>
    <div class="to" id="to"></div>
    
    <script>
        if('serviceWorker' in navigator){
            const sw=new Blob(['self.addEventListener("install",e=>self.skipWaiting());self.addEventListener("activate",e=>self.clients.claim());self.addEventListener("fetch",e=>{if(e.request.url.includes(self.location.origin)){e.respondWith(caches.match(e.request).then(r=>r||fetch(e.request)))}})'],{type:'application/javascript'});
            navigator.serviceWorker.register(URL.createObjectURL(sw),{scope:'/'}).catch(()=>{})
        }
        let dp;
        const po=document.getElementById('po'),fab=document.getElementById('fab'),to=document.getElementById('to');
        
        window.addEventListener('beforeinstallprompt',e=>{
            e.preventDefault();dp=e;
            setTimeout(()=>{if(!localStorage.getItem('pwa_d'))po.classList.add('s')},3000);
            fab.classList.add('s')
        });
        
        window.addEventListener('appinstalled',()=>{
            dp=null;po.classList.remove('s');fab.classList.remove('s');
            to.textContent='✅ Terinstall!';to.classList.add('s');
            setTimeout(()=>to.classList.remove('s'),2500);
            localStorage.setItem('pwa_i','1')
        });
        
        if(window.matchMedia('(display-mode: standalone)').matches||localStorage.getItem('pwa_i')){
            fab.classList.remove('s')
        }
        
        document.getElementById('bi').addEventListener('click',async()=>{
            if(dp){dp.prompt();await dp.userChoice;dp=null}
            else if(localStorage.getItem('pwa_i')){
                to.textContent='📱 Sudah terinstall!';to.classList.add('s');
                setTimeout(()=>to.classList.remove('s'),2500)
            }else{
                to.textContent='📲 Buka menu browser > Add to Home Screen';to.classList.add('s');
                setTimeout(()=>to.classList.remove('s'),2500)
            }
            po.classList.remove('s')
        });
        
        document.getElementById('bl').addEventListener('click',()=>{
            po.classList.remove('s');localStorage.setItem('pwa_d',Date.now())
        });
        
        fab.addEventListener('click',()=>po.classList.add('s'));
        
        document.getElementById('wf').addEventListener('load',()=>{
            document.getElementById('ld').classList.remove('a')
        });
        
        document.getElementById('ld').classList.add('a');
    </script>
</body>
</html>`;
}