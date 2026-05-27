// 监听启动按钮
document.getElementById('start-btn').addEventListener('click', async () => {
    // 1. 安全检查：拦截不允许注入的系统特权页面
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || tab.url.startsWith('chrome://') || tab.url.startsWith('edge://') || tab.url.startsWith('https://chrome.google.com')) {
        alert('❌ 处于系统特权页面或应用商店，无法在此页面注入 WebGPU 壁纸，请切换到普通网页后再试。');
        return;
    }

    // 2. 环境检查：防止 manifest 权限未配置导致崩溃
    if (!chrome.scripting) {
        alert('❌ 运行时未检测到 chrome.scripting 权限。请确保 manifest.json 中配置了 "scripting" 权限，并在 chrome://extensions 中重载了插件！');
        return;
    }

    chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: runWallpaperEngine
    });
    window.close(); // 点击后自动关闭小弹窗
});

// 监听关闭按钮
document.getElementById('close-btn').addEventListener('click', async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab) return;

    if (!chrome.scripting) return;

    chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: closeWallpaperEngine
    });
    window.close();
});

// ========================================================
// 核心注入函数：在当前页面构建你的双 WGSL 系统
// ========================================================
function runWallpaperEngine() {
    (function () {
        'use strict';

        // 如果已经存在终端，不重复创建
        if (document.getElementById('universal-wallpaper-canvas')) return;

        const CONFIG = {
            scaleFactor: 1.0,
            buttons: {
                toggleMusic: { text: '暂停音乐', icon: '⏸️', isFile: false },
                uploadAudio: { text: '自定义音频/视频声', icon: '🎵', isFile: true, accept: 'audio/*,video/*' },
                uploadBg: { text: '替换背景(图/视频)', icon: '🖼️', isFile: true, accept: 'image/*,video/*' }
            }
        };

        // 挂载到 window 上方便闭幕时彻底销毁
        window.WALLPAPER_STATE = window.WALLPAPER_STATE || {
            zoomScale: 1.0,
            panOffset: [0.0, 0.0],
            lastMousePos: [0, 0],
            isTKeyPressed: false,
            isAudioPlaying: false,
            stopWebGPURender: false,
            audioContext: null,
            audioSource: null,
            customAudio: null
        };
        const STATE = window.WALLPAPER_STATE;
        STATE.stopWebGPURender = false; // 重置停止标记

        function syncBackgroundTransform() {
            const container = document.getElementById('wallpaper-universal-container');
            if (!container) return;
            const cssScale = 1 / STATE.zoomScale;
            const cssX = -STATE.panOffset[0] * (window.innerWidth / 2) / STATE.zoomScale;
            const cssY = STATE.panOffset[1] * (window.innerHeight / 2) / STATE.zoomScale;
            container.style.transformOrigin = 'center center';
            container.style.transform = `translate(${cssX}px, ${cssY}px) scale(${cssScale})`;
        }

        function handleButtonClick(actionType, buttonEl) {
            if (actionType === 'toggleMusic') {
                if (!STATE.audioContext && !STATE.customAudio) return;
                let isSuspended = false;
                if (STATE.audioContext) {
                    if (STATE.audioContext.state === 'suspended') { STATE.audioContext.resume(); }
                    else { STATE.audioContext.suspend(); isSuspended = true; }
                }
                if (STATE.customAudio) {
                    if (STATE.customAudio.paused) { STATE.customAudio.play(); }
                    else { STATE.customAudio.pause(); isSuspended = true; }
                }
                STATE.isAudioPlaying = !isSuspended;
                buttonEl.innerText = STATE.isAudioPlaying ? '⏸️ 暂停音乐' : '▶️ 继续音乐';
            }
        }

        function handleFileSelect(actionType, event) {
            const file = event.target.files[0];
            if (!file) return;
            const fileURL = URL.createObjectURL(file);
            const isVideo = file.type.startsWith('video/');

            if (actionType === 'uploadAudio') {
                if (STATE.audioSource) { try { STATE.audioSource.stop(); } catch (e) { } STATE.audioSource = null; }
                if (STATE.audioContext) { STATE.audioContext.close(); STATE.audioContext = null; }
                if (STATE.customAudio) { STATE.customAudio.pause(); STATE.customAudio.remove(); }

                const audioEl = document.createElement(isVideo ? 'video' : 'audio');
                audioEl.src = fileURL;
                audioEl.loop = true;
                if (isVideo) audioEl.volume = 1.0;
                audioEl.play();
                STATE.customAudio = audioEl;
                STATE.isAudioPlaying = true;
                const toggleBtn = document.getElementById('btn-toggleMusic');
                if (toggleBtn) toggleBtn.innerText = '⏸️ 暂停音乐';
            } else if (actionType === 'uploadBg') {
                STATE.stopWebGPURender = true;
                const gpuCanvas = document.getElementById('universal-wallpaper-canvas');
                if (gpuCanvas) gpuCanvas.style.display = 'none';

                let container = document.getElementById('wallpaper-universal-container');
                if (!container) {
                    container = document.createElement('div');
                    container.id = 'wallpaper-universal-container';
                    container.style.cssText = 'position:fixed; top:0; left:0; width:100vw; height:100vh;pointer-events:none; display:flex; align-items:center; justify-content:center; overflow:hidden;';
                    document.body.insertBefore(container, document.body.firstChild);
                }
                container.innerHTML = '';

                const mediaEl = document.createElement(isVideo ? 'video' : 'img');
                mediaEl.src = fileURL;
                mediaEl.style.cssText = 'max-width:100%; max-height:100%; object-fit:contain; width:auto; height:auto;';
                if (isVideo) {
                    mediaEl.loop = true; mediaEl.muted = false; mediaEl.autoplay = true;
                    container.appendChild(mediaEl); mediaEl.play();
                } else {
                    container.appendChild(mediaEl);
                }
                STATE.zoomScale = 1.0; STATE.panOffset = [0.0, 0.0];
                syncBackgroundTransform();
            }
        }
        function injectGlobalStyles(canvas) {
            canvas.id = 'universal-wallpaper-canvas';
            // 让 Canvas 乖乖在当前网页最底层做背景
            Object.assign(canvas.style, {
                position: 'fixed',
                top: '0',
                left: '0',
                width: '100vw',
                height: '100vh',
                zIndex: '-99999',
                pointerEvents: 'none'
            });

            if (!document.getElementById('universal-wallpaper-canvas')) {
                document.body.insertBefore(canvas, document.body.firstChild);
            }

            // 1. 注入强力通配符 CSS，让所有静态元素及伪元素的背景失效
            if (!document.getElementById('wallpaper-transparent-helper')) {
                const style = document.createElement('style');
                style.id = 'wallpaper-transparent-helper';
                style.textContent = `
                    html, body,
                    body *,
                    body *::before,
                    body *::after {
                        background: transparent !important;
                        background-color: transparent !important;
                        background-image: none !important;
                    }
                    html {
                        background: transparent !important;
                    }
                `;
                document.head.appendChild(style);
            }

            // 提取公共的清除内联背景逻辑，排除我们的控制面板和 Canvas
            function clearElementBackground(el) {
                // 绝对不能把我们自己的 WebGPU 画布、提示面板和控制栏给弄透明消失了！
                if (
                    el.id === 'universal-wallpaper-canvas' ||
                    el.id === 'pubg-hint-panel' ||
                    el.id === 'wallpaper-control-bar' ||
                    el.closest('#pubg-hint-panel') ||
                    el.closest('#wallpaper-control-bar')
                ) {
                    return;
                }
                el.style.setProperty('background', 'transparent', 'important');
                el.style.setProperty('background-color', 'transparent', 'important');
                el.style.setProperty('background-image', 'none', 'important');
            }

            // 2. 首次启动时，强制清理当前页面所有顽固的内联属性背景
            document.querySelectorAll('*').forEach(clearElementBackground);

            // 3. 学习别人的核心：开启动态监听。一旦网页加载新内容（如滚动刷出的新流、弹窗），自动秒杀其背景
            if (window.wallpaperMutationObserver) {
                window.wallpaperMutationObserver.disconnect();
            }
            window.wallpaperMutationObserver = new MutationObserver(() => {
                document.querySelectorAll('*').forEach(clearElementBackground);
            });
            window.wallpaperMutationObserver.observe(document.body, { childList: true, subtree: true });
        }

        function createPubgHintPanel() {
            if (document.getElementById('pubg-hint-panel')) return;
            const panel = document.createElement('div');
            panel.id = 'pubg-hint-panel';
            panel.style.cssText = 'position:fixed;top:20%;right:20px;z-index:9999999;width:290px;background:rgba(12,16,21,0.85);border-left:4px solid #F2A900;border-top:1px solid rgba(242,169,0,0.3);border-bottom:1px solid rgba(242,169,0,0.3);border-right:1px solid rgba(242,169,0,0.3);box-shadow:0 10px 30px rgba(0,0,0,0.7);padding:15px;font-family:\'Segoe UI\',Impact,Arial,sans-serif;color:#fff;transform:skewX(-5deg);transition:all 0.3s ease;opacity:1;letter-spacing:0.5px;';
            panel.innerHTML = `
                <div style="font-weight:900;font-size:13px;color:#F2A900;text-transform:uppercase;margin-bottom:2px;transform:skewX(5deg);display:flex;justify-content:space-between;"><span>WLT🔻🔻Wallpaper Engine</span><span style="font-size:10px;color:rgba(255,255,255,0.4);">WT</span></div>
                <div style="font-weight:800;font-size:16px;margin-bottom:10px;transform:skewX(5deg);">画布壁纸控制终端--关注<a href="https://space.bilibili.com/1451656982/favlist?fid=1480969382" target="_blank" style="color:#F2A900;text-decoration:underline;">🔶</a></div>
                <div style="height:1px;background:linear-gradient(to right,rgba(242,169,0,0.6),transparent);margin-bottom:12px;"></div>
                <div style="transform:skewX(5deg);font-size:12px;line-height:1.8;">
                    <div style="margin-bottom:8px;display:flex;align-items:flex-start;"><span style="background:#F2A900;color:#000;padding:1px 5px;font-weight:bold;border-radius:2px;margin-right:8px;font-size:11px;min-width:60px;text-align:center;">ALT + T</span><span style="color:#e0e0e0;">同时按住时：<b>滚动滚轮</b> 缩放画布</span></div>
                    <div style="margin-bottom:8px;display:flex;align-items:flex-start;"><span style="background:#F2A900;color:#000;padding:1px 5px;font-weight:bold;border-radius:2px;margin-right:8px;font-size:11px;min-width:60px;text-align:center;">ALT + T</span><span style="color:#e0e0e0;">同时按住时：<b>拖动鼠标</b> 平移画布</span></div>
                    <div style="margin-bottom:8px;display:flex;align-items:flex-start;"><span style="background:#ff4444;color:#fff;padding:1px 5px;font-weight:bold;border-radius:2px;margin-right:8px;font-size:11px;min-width:60px;text-align:center;">ALT + B</span><span style="color:#ffb3b3;"><b>隐形滚动条 + 隐藏底部控制栏</b></span></div>
                    <div style="height:1px;background:rgba(255,255,255,0.1);margin:10px 0;"></div>
                    <div style="font-size:12px;color:rgba(255,255,255,0.6);text-align:right;">提示面板开关：快捷键 ALT + W</div>
                </div>
            `;
            document.body.appendChild(panel);
        }

        function createUnifiedControlBar() {
            let controlBar = document.getElementById('wallpaper-control-bar');
            if (controlBar) return controlBar;
            controlBar = document.createElement('div');
            controlBar.id = 'wallpaper-control-bar';
            controlBar.style.cssText = 'position:fixed; bottom:20px; left:20px; z-index:999999; display:flex; gap:10px; align-items:center; transition: all 0.3s ease; opacity:1;';
            document.body.appendChild(controlBar);

            Object.keys(CONFIG.buttons).forEach(key => {
                const btnCfg = CONFIG.buttons[key];
                const baseStyle = 'padding:8px 12px; background:rgba(0,0,0,0.8); color:#fff; border:1px solid rgba(255,255,255,0.4); border-radius:3px; cursor:pointer; font-size:13px; font-family:sans-serif; display:inline-block; transition: background 0.2s;';
                if (btnCfg.isFile) {
                    const label = document.createElement('label');
                    label.innerHTML = `${btnCfg.icon} ${btnCfg.text}`;
                    label.style.cssText = baseStyle;
                    const input = document.createElement('input');
                    input.type = 'file'; input.accept = btnCfg.accept; input.style.display = 'none';
                    input.addEventListener('change', (e) => handleFileSelect(key, e));
                    label.appendChild(input); controlBar.appendChild(label);
                } else {
                    const btn = document.createElement('button');
                    btn.id = `btn-${key}`; btn.innerText = `${btnCfg.icon} ${btnCfg.text}`; btn.style.cssText = baseStyle;
                    btn.addEventListener('click', () => handleButtonClick(key, btn));
                    controlBar.appendChild(btn);
                }
            });
            return controlBar;
        }

        // 把监听器挂载到独立命名空间，方便以后解绑
        window.wallpaperHandlers = window.wallpaperHandlers || {};

        function initInputListeners(canvas) {
            window.wallpaperHandlers.keydown = (e) => {
                if (e.key === 't' || e.key === 'T') STATE.isTKeyPressed = true;
                if (e.altKey && (e.key === 'w' || e.key === 'W')) {
                    e.preventDefault();
                    const panel = document.getElementById('pubg-hint-panel');
                    if (panel) {
                        const isVisible = panel.style.opacity === '1';
                        panel.style.opacity = isVisible ? '0' : '1';
                        panel.style.transform = isVisible ? 'skewX(-5deg) translateX(340px)' : 'skewX(-5deg) translateX(0)';
                    }
                }
                if (e.altKey && (e.key === 'b' || e.key === 'B')) {
                    e.preventDefault();
                    const bar = document.getElementById('wallpaper-control-bar');
                    if (bar) {
                        const isHidden = bar.style.opacity === '0';
                        bar.style.opacity = isHidden ? '1' : '0';
                        bar.style.pointerEvents = isHidden ? 'auto' : 'none';
                        bar.style.transform = isHidden ? 'translateY(0)' : 'translateY(50px)';
                    }
                    let killer = document.getElementById('pubg-scrollbar-killer');
                    if (!killer) {
                        killer = document.createElement('style'); killer.id = 'pubg-scrollbar-killer';
                        killer.textContent = `html, body, html *, div, section { scrollbar-width: none !important; -ms-overflow-style: none !important; } ::-webkit-scrollbar { display: none !important; width: 0 !important; height: 0 !important; }`;
                        document.head.appendChild(killer);
                    } else { killer.remove(); }
                }
            };

            window.wallpaperHandlers.keyup = (e) => { if (e.key === 't' || e.key === 'T') STATE.isTKeyPressed = false; };

            window.wallpaperHandlers.wheel = (e) => {
                if (!e.altKey || !STATE.isTKeyPressed) return;
                e.preventDefault();
                const rect = canvas.getBoundingClientRect();
                const ndcX = (2.0 * (e.clientX - rect.left) - canvas.width) / canvas.width;
                const ndcY = (canvas.height - 2.0 * (e.clientY - rect.top)) / canvas.width;
                const zoomFactor = e.deltaY < 0 ? 0.85 : 1.15;
                const nextScale = STATE.zoomScale * zoomFactor;
                if (nextScale < (1.0 / 40) || nextScale > 1.3) return;
                STATE.panOffset[0] = ndcX * STATE.zoomScale + STATE.panOffset[0] - ndcX * nextScale;
                STATE.panOffset[1] = ndcY * STATE.zoomScale + STATE.panOffset[1] - ndcY * nextScale;
                STATE.zoomScale = nextScale;
                syncBackgroundTransform();
            };

            window.wallpaperHandlers.mousemove = (e) => {
                const deltaX = e.clientX - STATE.lastMousePos[0];
                const deltaY = e.clientY - STATE.lastMousePos[1];
                if (e.altKey && STATE.isTKeyPressed) {
                    STATE.panOffset[0] -= ((deltaX * 2.0) / canvas.width) * STATE.zoomScale;
                    STATE.panOffset[1] -= ((-deltaY * 2.0) / canvas.width) * STATE.zoomScale;
                    syncBackgroundTransform();
                }
                STATE.lastMousePos = [e.clientX, e.clientY];
            };

            window.addEventListener('keydown', window.wallpaperHandlers.keydown);
            window.addEventListener('keyup', window.wallpaperHandlers.keyup);
            window.addEventListener('wheel', window.wallpaperHandlers.wheel, { passive: false });
            window.addEventListener('mousemove', window.wallpaperHandlers.mousemove);
        }

        async function initWebGPULandscape() {
            const canvas = document.createElement('canvas');
            const adapter = await navigator.gpu?.requestAdapter();
            const device = await adapter?.requestDevice();
            if (!device) { alert('当前环境不支持 WebGPU，但您仍然可以上传并管理自定义背景！'); return; }

            const context = canvas.getContext('webgpu');
            const format = navigator.gpu.getPreferredCanvasFormat();
            context.configure({ device, format, alphaMode: 'premultiplied' });

            injectGlobalStyles(canvas);
            createPubgHintPanel();
            createUnifiedControlBar();
            initInputListeners(canvas);

            const kSampleRate = 48000;
            const kDuration = 160;
            const kNumSamples = kSampleRate * kDuration;

            // ==========================================
            // 🔥 完美带回：你的双 WGSL 解算源码核心
            // ==========================================

            // 【Shader部分源码保持原版】
            const renderWgsl = `
        struct Uniforms { iResolution: vec3f, iTime: f32, zoomScale: f32, _padding: f32, panOffset: vec2f }
        @group(0) @binding(0) var<uniform> uniforms: Uniforms;
        const kNumPaths = 116; 
        const kPathData = array<i32, 2999>(209949345, 2417254, 2376294, 1437702, 159756, 49182, 45545, 41692, 46280, 46280, 173260, 619708, 746680, 1320104,
2343896, 2573272, 2757592, 3183594, 3236841, 3371994, 3437467, 3552132, 3728222, 4047678, 4088626, 4125478, 4137727,
4133623, 4289268, 4383470, 4412105, 4428459, 4502187, 4596381, 4625049, 4768388, 4797055, 4313389, 2756608, 1437702,
77962115, 5281113, 438702, 4843180, 4957709, 5072272, 5064010, 5059845, 5702571, 5719164, 5715279, 5719604, 5723911,
5486311, 5088979, 4843180,
226068886, 2639469, 2593392, 5100895, 4727866, 3568747, 2597938, 2528301, 2479148, 2421799, 2339857, 2204678, 2110461,
1909796, 1791051, 1266825, 738503, 222408, 144623, 99590, 91396, 46368, 54671, 46617, 50825, 620396, 997472, 1570975,
2140382, 2185353, 2230407, 3577931, 4114498, 4220883, 4323172, 4982377, 5105167, 5232054, 5170633, 5170604, 5170574,
5145976, 5100895,
145012938, 1012000, 962642, 1863927, 1544438, 1302734, 979150, 528592, 49439, 49456, 49478, 49499, 49522, 192843,
327990, 536867, 831744, 1347855, 1421587, 1536278, 1749287, 1855773, 1925396, 1974535, 1966338, 1949946, 1908984,
1863927,
245676234, 2056769, 1474897, 2720071, 2535694, 2310384, 2015479, 1868024, 1982718, 1982743, 2150694, 2339144, 2113935,
1733123, 1184262, 1073692, 1053216, 1249819, 1258011, 1360407, 999990, 999993, 1270373, 1565317, 1839791, 2032334,
1925824, 1651366, 1446546, 1053296, 815738, 881337, 635729, 582547, 971614, 1020732, 1389346, 1753864, 2446095, 2765518,
3080846, 3535380, 3531251, 3531218, 3178967, 2720071,
228899018, 3593383, 1495247, 5064011, 5051705, 4904189, 4793558, 4682925, 4568194, 4424798, 4146208, 3822609, 3462156,
3269638, 3040265, 2860024, 2823155, 2544601, 2466776, 2409432, 2315225, 2270176, 2225126, 2130934, 2122746, 2098179,
2188288, 2311190, 2757724, 2507805, 2761793, 2901078, 3060825, 3220572, 3458146, 3740780, 4064404, 4433086, 4875639,
5051767, 5088631, 5080416, 5064011,
89941871, 570579, 466995, 545981, 382148, 369854, 312527, 255200, 103679, 169219, 230663, 468221, 722136, 836808,
902331, 1041568, 857262, 705718, 545981,
123496303, 741745, 634957, 1020203, 913702, 880932, 717095, 602410, 446784, 291159, 246109, 156012, 143737, 106914,
221631, 504244, 1106332, 811364, 1126735, 1212745, 1286474, 1376588, 1257792, 1134904, 1020203,
89941871, 1586535, 217140, 1799501, 1803571, 1537353, 1484120, 1414507, 1369499, 1422747, 1467804, 1439106, 1619298,
1631582, 1721683, 1754449, 1807694, 1799505, 1799501,
39610223, 1729556, 188461, 1803250, 1663997, 1541095, 1557485, 1762369, 1922024, 1803250,
123496303, 1767435, 450619, 1996786, 1910770, 1845217, 1787868, 1656784, 1353729, 1329170, 1316892, 1353771, 1443895,
1538115, 1697862, 1783868, 1869874, 1968145, 2009100, 2050055, 2201599, 2222062, 2222050, 2082802, 1996786,
73164655, 2819252, 20485, 2839733, 2839731, 2827439, 2815152, 2806960, 2798770, 2798774, 2798777, 2806968, 2819255,
2823351, 2839734, 2839733,
56387439, 3310512, 12292, 3326895, 3318704, 3306417, 3302316, 3302319, 3298228, 3302325, 3306421, 3318706, 3326895,
73164655, 3302833, 77855, 3380662, 3380659, 3319206, 3306915, 3249554, 3224983, 3249590, 3261898, 3274190, 3306960,
3347921, 3372480, 3380662,
73164655, 3982647, 118831, 4052257, 4039952, 3966216, 3937567, 3929381, 3876170, 3867995, 3863908, 3872103, 3900775,
3945831, 4101462, 4052257,
89941871, 4387517, 61466, 4367013, 4326056, 4330158, 4334264, 4338374, 4346578, 4358868, 4362965, 4395735, 4403927,
4416200, 4403904, 4453041, 4432554, 4399779, 4367013,
123496303, 4462306, 667853, 5035577, 4859524, 4576955, 4318965, 4196127, 3794766, 3803020, 3823518, 3975068, 4044708,
4069288, 4097967, 4102064, 4159404, 4798298, 4929342, 4769544, 4794054, 4830897, 4900490, 5133845, 5035577,
57964434, 1947124, 286829, 2209210, 2110855, 1660438, 1840722, 1885793, 2045491, 2065964, 2184710, 2237900, 2209210,
76782559, 3073069, 196648, 3122181, 2876452, 2876493, 2929747, 2958422, 3101763, 3154998, 3208232, 3273735, 3224583,
3200007, 3163143, 3122181,
238629941, 1124357, 1114517, 1726792, 1288563, 764295, 256333, 194919, 113028, 35226, 10367, 55184, 38542, 38512,
267948, 382648, 808670, 1091377, 1410939, 1849220, 2238257, 2209599, 2090867, 1644433, 1644433, 1767317, 1832853,
1922962, 1861536, 1701789, 1623971, 1775537, 1951666, 2111409, 2119610, 1738691, 1501111, 1423284, 870389, 1181758,
1472643, 1947775, 2226293, 1996998, 1886465, 1726792,
88951379, 542405, 499807, 796392, 644812, 407187, 54886, 42611, 42635, 42658, 329410, 681704, 943897, 964380, 1034021,
1042210, 1034003, 849649, 796392,
92567391, 2334856, 594051, 2727945, 2514949, 2080779, 1740810, 1847390, 1921158, 2236616, 2355423, 2498795, 2633978,
2736389, 2834699, 2933004, 2658417, 2781225, 2727945,
77962115, 5629779, 94244, 5535603, 5535599, 5715759, 5719873, 5723980, 5724016, 5719921, 5670773, 5580663, 5535604,
5535604, 5535604, 5535603,
77962115, 4002537, 77842, 3961566, 3998437, 4076275, 4076276, 4080373, 4059897, 4047610, 4031227, 4031225, 4002545,
3969769, 3924695, 3961566,
161848195, 4354486, 1360302, 4432358, 4080094, 3789254, 3482010, 3465624, 3191141, 3080515, 2994391, 2998392, 3121166,
3121164, 3125259, 3125258, 3989512, 4853770, 5718026, 5718312, 5718599, 5718885, 5681995, 5665593, 5559086, 5268244,
5071624, 4879059, 4809404, 4575727, 4432358,
161848195, 3704976, 2011364, 1694068, 1734962, 1865958, 2013356, 2365581, 2570325, 2873375, 3332083, 3799012, 4286439,
4691942, 4913084, 5027770, 5240780, 5519276, 5719994, 5720101, 5720208, 5720314, 5249267, 4729072, 4233476, 3684635,
3254589, 3119428, 2484581, 1825141, 1694068,
74153051, 2545984, 852052, 2107685, 1976627, 1739106, 1702259, 1694085, 1694093, 1694100, 2599254, 2697551, 3401995,
2967788, 2513142, 2107685,
74153051, 4577659, 1138830, 5368045, 5081389, 3905967, 3439114, 4196874, 4958730, 5720586, 5720495, 5720404, 5720314,
5601528, 5482741, 5368045,
141261915, 4933423, 794768, 5351076, 5293727, 5105316, 4839085, 4826801, 4814523, 4810429, 4839159, 4957995, 4876093,
4654958, 4392844, 4138928, 4507560, 4884415, 5253041, 5265328, 5466002, 5715779, 5732146, 5719829, 5719810, 5551835,
5506737, 5351076,
92580733, 3074404, 2293926, 4413653, 3561711, 1931645, 1919358, 1354166, 1079774, 780811, 1665545, 2554378, 3439114,
4368756, 5228823, 5372142, 5212350, 4667596, 4413653,
92580733, 5497755, 225409, 5718884, 5694297, 5665601, 5632827, 5567278, 5399323, 5321498, 5272393, 5350291, 5399488,
5419985, 5657627, 5719068, 5727260, 5722984, 5718884,
147508922, 2314382, 639113, 2355426, 2466037, 2584832, 2711819, 2765072, 2928920, 2957592, 2949395, 2945295, 2937100,
2769163, 2621687, 2474217, 2076861, 1851504, 1744907, 1748998, 1675269, 1683466, 1822827, 1847405, 1986712, 2089143,
2220237, 2355426,
80400058, 3051715, 323770, 3322202, 3096815, 3059796, 3125258, 2994186, 2863113, 2727945, 2748543, 2785541, 3178839,
3223902, 3375485, 3322202,
97177274, 4600175, 434534, 4792891, 4551043, 4612294, 4685834, 4513802, 4341769, 4169737, 4165789, 4276540, 4342156,
4411868, 4588165, 4874961, 5034710, 4825690, 4792891,
147508922, 3532881, 1609901, 5035958, 4634542, 3913636, 3385292, 2815988, 2197569, 1951954, 1923299, 1927423, 1939707,
2095314, 2246832, 2386061, 2639951, 2996258, 3344396, 3864551, 4409332, 4601839, 4634607, 4634606, 4724710, 4810717,
5146552, 5035958,
80400058, 5150909, 569393, 5388451, 5134508, 4864187, 4606158, 4581584, 4860104, 5368045, 5400815, 5642429, 5666991,
5724300, 5445793, 5388451,
80400058, 4589592, 1130666, 3905667, 3578031, 3459266, 3971219, 4446311, 5142488, 5719996, 5719970, 5719944, 5719918,
5085059, 4372548, 3905667,
147508922, 5170283, 544990, 5346189, 5067781, 4703287, 4625557, 4777169, 4928781, 5064010, 5121342, 5121300, 5547231,
5645523, 5670090, 5670069, 5670031, 5547090, 5588046, 5624907, 5661823, 5719182, 5719144, 5719106, 5719067, 5518326,
5403592, 5346189,
55857202, 451247, 450841, 49763, 49875, 49987, 54195, 968, 308064, 385852, 680624, 901526, 49763,
122966066, 1303153, 507943, 1684094, 1462873, 1245772, 1184331, 1131082, 807500, 799322, 795235, 844386, 885348, 979561,
1036900, 1262187, 1266284, 1450610, 1610369, 1696393, 1807000, 1806999, 1811091, 1700481, 1684094,
72634418, 2474051, 245820, 2678898, 2539585, 2519093, 2461703, 2392071, 2293767, 2228232, 2306098, 2523221, 2658419,
2699389, 2719872, 2678898,
72634418, 2786285, 278551, 3064833, 3056636, 3044344, 2933731, 2814934, 2511831, 2507737, 2597858, 2704362, 2794481,
2810866, 2966532, 3064833,
89411634, 4974326, 286789, 5244638, 5256918, 5260990, 5220026, 5121713, 4933307, 4802239, 4761295, 4728546, 4687603,
4728589, 4810533, 4871996, 4953902, 5220084, 5244638,
110400660, 2618416, 188458, 2434104, 2434088, 2495510, 2548750, 2618377, 2704390, 2782217, 2802704, 2806806, 2774050,
2700337, 2667578, 2614353, 2610260, 2573403, 2548827, 2487387, 2430021, 2434104,
93623444, 1721777, 135218, 1656289, 1619427, 1586611, 1619355, 1648010, 1713539, 1783167, 1828226, 1848706, 1852807,
1856907, 1799585, 1795492, 1705418, 1709535, 1656289,
89609031, 2651186, 163883, 2716679, 2782217, 2814992, 2802711, 2798618, 2692139, 2675760, 2618428, 2593871, 2536540,
2528350, 2487381, 2487378, 2536485, 2688029, 2716679,
89609031, 1721778, 139320, 1656291, 1648107, 1582526, 1598899, 1623455, 1680788, 1725826, 1721722, 1860991, 1844612,
1811865, 1754534, 1729980, 1709513, 1668566, 1656291,
176977509, 1746350, 81956, 1762702, 1729938, 1713558, 1693084, 1693091, 1672618, 1668529, 1664440, 1676727, 1697199,
1721763, 1746341, 1721777, 1705402, 1729977, 1729982, 1729983, 1717703, 1709513, 1684942, 1701330, 1705425, 1705424,
1742271, 1746364, 1766831, 1824150, 1824149, 1832336, 1795466, 1762702,
160200293, 2622511, 151586, 2655248, 2569236, 2544668, 2516005, 2491438, 2470966, 2483265, 2516029, 2516016, 2536505,
2544693, 2589743, 2597938, 2610230, 2585677, 2569293, 2557006, 2565201, 2573392, 2593872, 2638908, 2651193, 2728990,
2778148, 2765852, 2745360, 2724877, 2655248,
53622817, 230640, 184367, 414913, 283870, 169215, 50463, 46348, 46283, 50369, 140485, 328899, 414913,
456276001, 692975, 667985, 758382, 725619, 783045, 525120, 430956, 381847, 246760, 201732, 115752, 46145, 25491, 33728,
246626, 299849, 447211, 488145, 529078, 590426, 565848, 553559, 533081, 504417, 397951, 311975, 197316, 127699, 389703,
406057, 414235, 369195, 332345, 217702, 45735, 41626, 33380, 45607, 49643, 160241, 250363, 365043, 504296, 508394,
590317, 668139, 938463, 1098188, 1233339, 1311150, 1364382, 1352107, 1229269, 1130982, 987646, 872973, 758299, 746012,
979475, 1028621, 1057289, 1053196, 1012245, 971295, 918054, 864813, 909868, 950829, 995888, 1012274, 860729, 819778,
995910, 1020486, 1139273, 1213007, 1036870, 823898, 868957, 1032810, 979560, 909927, 795242, 758382,
254949409, 544924, 508050, 49162, 385034, 720906, 1052682, 1015837, 852007, 831538, 835638, 1011756, 1011760, 1011761,
970806, 913475, 856144, 880724, 905305, 835681, 675956, 635016, 667783, 708740, 745603, 667793, 614557, 655514, 671896,
766104, 766105, 675995, 463042, 544956, 565434, 565436, 540864, 458957, 409827, 360695, 246021, 213261, 184597, 168216,
69932, 53550, 37072, 49258, 49162,
35133205, 222448, 184368, 410818, 263398, 161029, 50464, 38173, 394432, 410818,
35133205, 1198187, 73757, 1124488, 1165433, 1239118, 1259601, 1271891, 1161346, 1124488,
35133205, 1067102, 127003, 940153, 1128533, 1153093, 1181763, 1198150, 1022070, 940153,
35133205, 936006, 188445, 747612, 903245, 1026100, 1099817, 1128498, 755812, 747612,
51910421, 1194293, 397369, 1501467, 1272169, 801134, 801131, 797031, 1177951, 1390892, 1579263, 1595644, 1501467,
35133205, 1087436, 458763, 645072, 849874, 1066945, 1279939, 1546182, 628696, 645072,
51910421, 735191, 679971, 55277, 71652, 661486, 833511, 1005536, 1419188, 1259464, 882682, 518135, 55277,
51910421, 538433, 499772, 38669, 46853, 210704, 296735, 681822, 1029997, 1042291, 894845, 259869, 38669,
68687637, 1276160, 544841, 1480964, 1202498, 731466, 796995, 829758, 1145147, 1399053, 1517812, 1714379, 1763512,
1824951, 1546485, 1480964,
68687637, 759680, 491539, 763789, 690062, 268154, 272242, 276333, 427899, 509822, 956307, 1243001, 1247108, 1251209,
841613, 763789,
35133205, 512095, 340001, 856126, 553071, 196736, 172158, 417909, 630868, 856126,
51910421, 401488, 364563, 766013, 680010, 487508, 401495, 311386, 41058, 41054, 36947, 237667, 766013,
51910421, 286909, 249877, 540840, 463031, 397502, 295109, 225483, 37071, 37068, 37058, 192723, 540840,
35133205, 143916, 114720, 262668, 205345, 37453, 33352, 29252, 213531, 262668,
35133205, 176724, 147502, 328230, 139887, 29314, 29313, 29311, 234052, 328230,
337123093, 729204, 327790, 831538, 839734, 1011756, 1011760, 974907, 827467, 905305, 839781, 712816, 635015, 671877,
708739, 745603, 671889, 618653, 655514, 671896, 770201, 766105, 708766, 471232, 565435, 561340, 438490, 409827, 401628,
479432, 520384, 512190, 512188, 524473, 622758, 643236, 733338, 716955, 651420, 626845, 618653, 667791, 716934, 696454,
651400, 618635, 622727, 671859, 888921, 847949, 884804, 987186, 966706, 823353, 819251, 819245, 950301, 1011731,
1036302, 1052678, 1056778, 1056788, 843820, 831538,
35133205, 4169748, 4106, 4169738, 4177930, 4177946, 4173852, 4165663, 4165642, 4169738,
102242069, 3925301, 45087, 3880276, 3880271, 3896656, 3949856, 3962135, 3962134, 3966235, 3974438, 3974439, 3933505,
3925320, 3904845, 3888467, 3884372, 3884372, 3880276, 3880276, 3880276, 3880276,
521672469, 3691029, 2023953, 4432363, 4424162, 3633636, 3076421, 3047740, 2961690, 2949401, 2564367, 2195662, 2134209,
1937559, 1835121, 1736758, 1699871, 1667081, 1679369, 1732612, 1712276, 2482419, 2515191, 2740497, 2949399, 2953495,
2937104, 2920711, 2826458, 2777251, 2764942, 2715775, 2633838, 2568290, 2338872, 2220042, 2220041, 2220040, 2236425,
2236425, 2297887, 2400315, 2494543, 2588771, 2625640, 2760840, 2748510, 2719753, 2727944, 2736136, 2748478, 2752588,
2764954, 2842855, 3014954, 3437004, 4424167, 4424165, 4264293, 4165719, 4178007, 4190294, 4272423, 4338044, 4481584,
4780743, 4973288, 5124871, 5514023, 5624630, 5657405, 5714778, 5718883, 5718886, 5718887, 5714791, 5714790, 5661506,
5632828, 5604149, 5407522, 5325595, 5288850, 5424053, 5542950, 5358512, 5280622, 5309209, 5280535, 5120776, 4973293,
4846292, 4788924, 4694672, 4600420, 4497955, 4432363,
135796501, 2693484, 1912989, 2185571, 2611517, 3193108, 3479811, 3893482, 4233424, 4606159, 4208861, 3725564, 3447052,
2677049, 2034038, 1726868, 1321403, 797194, 793098, 784906, 780810, 784904, 1063384, 1571230, 1690002, 1804678, 1898877,
2185571,
454563605, 1128303, 1081619, 1165381, 968727, 1054706, 1181651, 1267646, 1345468, 1451951, 1705914, 1783740, 2013110,
1832886, 1611687, 1542050, 1640351, 1779610, 1828760, 1763224, 1619860, 1591187, 1836911, 1800081, 2111314, 2017117,
1845105, 1750903, 1656702, 1456001, 1402755, 1124170, 1042204, 710366, 374433, 124562, 46731, 46725, 46721, 46716,
300688, 677593, 415392, 304778, 177786, 50793, 46693, 50784, 50780, 120431, 206450, 304772, 939768, 1386356, 1410939,
1730427, 1955681, 2209599, 2090867, 1644433, 1644433, 1767317, 1832853, 1922962, 1861536, 1701789, 1623971, 1607588,
1882035, 2111409, 1963975, 1632191, 1476536, 1226697, 940038, 1181758, 1448060, 1788021, 2185333, 2189429, 2185341,
2168957, 1820800, 1398915, 1165381,
521672469, 3696675, 2023793, 2799614, 2869239, 2852834, 2815962, 2824152, 2848733, 2856931, 2873326, 2852852, 2848760,
2906098, 2820083, 3315663, 3557309, 3921841, 4122541, 4523898, 4609895, 4859709, 4847410, 4691719, 4679414, 4679413,
4687602, 4687603, 4720395, 4851502, 4871993, 4871993, 5248759, 5248723, 5248710, 5240510, 5211836, 5101235, 4789954,
4789951, 4789947, 5072562, 5183159, 5236409, 5269173, 5269206, 5269238, 4794205, 4155310, 4143024, 4712360, 5040053,
5175199, 5314441, 5465977, 5547890, 5633902, 5724014, 5425016, 5203869, 4962248, 4503576, 4413493, 4020340, 3831953,
3639473, 3426499, 3844238, 4225102, 4589575, 4622334, 5027769, 5027768, 4761519, 4491186, 4224946, 3852209, 3528646,
3176414, 2902002, 2500639, 2148488, 1878229, 1685841, 1706386, 1702291, 1681813, 1677716, 1673607, 1694045, 1706313,
1804541, 2005155, 2177141, 2353223, 2603028, 2799614,
119019285, 883042, 835637, 1718605, 1091964, 645502, 252239, 219486, 129418, 51608, 104835, 178534, 235853, 166211,
47409, 51501, 379224, 395618, 670055, 997741, 1386850, 1710405, 1722692, 1722700, 1718605,
689444629, 2376617, 2330910, 2917346, 2827228, 2577370, 2409434, 2266079, 2266077, 2020367, 1954845, 1926177, 1909797,
1877038, 1885251, 1881150, 1852461, 1889322, 1807418, 1709134, 1594462, 1483887, 1315977, 750792, 193733, 111813, 74946,
46274, 58558, 206022, 406721, 906419, 1385599, 1672271, 1553493, 1401935, 1377357, 1139771, 959477, 951281, 922598,
930790, 955376, 1008644, 1152034, 1254450, 1389639, 1524812, 1684556, 1872943, 2118640, 2282460, 2388944, 2683864,
2819035, 3007455, 3191784, 3220456, 3281896, 3371969, 3417006, 3474321, 3515263, 3736417, 3961667, 4027196, 4092716,
4121363, 4121353, 4129527, 4121335, 4088565, 4080372, 4072182, 4059897, 4047611, 4047611, 4088578, 4084481, 3986167,
3936989, 3887814, 3928790, 4063985, 4121332, 4174583, 4276978, 4342504, 4412126, 4391623, 4432565, 4448940, 4698763,
4702861, 4711055, 4502185, 4444854, 4412094, 4424416, 4362985, 4297459, 4219640, 4141815, 4137719, 4137764, 4092722,
4072249, 3883857, 3756899, 3658612, 3535746, 3474333, 3392452, 3314664, 3228652, 3134443, 2978786, 2937826, 2966503,
3064830, 3068929, 3068929, 3060738, 3056641, 3032059, 2954216, 2917346,
337123093, 3925339, 1429970, 3265542, 3531789, 3847182, 4101157, 4375626, 4465764, 4617361, 4711483, 5096423, 5215161,
5264295, 5342089, 5346188, 5354383, 5272493, 5206981, 5120997, 4903961, 4813885, 4805695, 4641919, 4637847, 4916488,
5162326, 5191106, 5113388, 4941439, 4847276, 4753113, 4654854, 4532014, 4740820, 5092934, 5174718, 5162341, 4838628,
4564108, 4387925, 4178993, 4043815, 3953696, 3638288, 3458062, 3249162, 2966531, 2847736, 2737134, 2597859, 2503642,
2495450, 2503641, 2507737, 2663395, 2753515, 2872311, 2892793, 3015679, 3060736, 3105793, 3126275, 3265542,
68687637, 5273298, 446519, 5396134, 5469870, 5723907, 5723907, 5695242, 5531327, 5383848, 5236383, 4826802, 4826797,
4826792, 5306011, 5396134,
51910421, 4014827, 57358, 4076275, 4055792, 3969760, 3957469, 3961570, 3990255, 4043514, 4055800, 4059895, 4076275,
169350933, 3556676, 221298, 3335595, 3335591, 3339687, 3343787, 3351985, 3360174, 3397019, 3405207, 3470706, 3491172,
3626251, 3630352, 3675386, 3691760, 3732699, 3744983, 3777746, 3732707, 3728613, 3687668, 3663108, 3634452, 3564855,
3442062, 3401121, 3372464, 3372471, 3360183, 3351990, 3335599, 3335595,
102242069, 3310501, 28691, 3318676, 3326866, 3326867, 3322773, 3318679, 3310499, 3302319, 3298230, 3310518, 3322799,
3326892, 3335082, 3339178, 3339181, 3310520, 3298232, 3281848, 3306390, 3318676,
51910421, 3019805, 45062, 3064855, 3068951, 3060761, 3040283, 2999328, 2999331, 2991139, 2974755, 3044375, 3064855,
51910421, 2999337, 36870, 2962480, 2966575, 2995238, 3028004, 3036195, 3028004, 3011623, 2987051, 2970671, 2962480,
35133205, 2970677, 28678, 2942009, 2942008, 2982959, 2991151, 2999343, 2942011, 2942009,
51910421, 2933911, 53258, 2880655, 2880653, 2880653, 2884752, 2892949, 2987170, 2954402, 2942114, 2880658, 2880655,
51910421, 2835474, 45062, 2798604, 2810892, 2868237, 2880527, 2843667, 2810904, 2810902, 2806805, 2790412, 2798604,
135796501, 2815169, 24595, 2790585, 2790580, 2802862, 2815150, 2827438, 2839731, 2839733, 2839735, 2827440, 2815152,
2802864, 2794685, 2806980, 2827476, 2831561, 2839755, 2839756, 2839757, 2831567, 2823377, 2823377, 2815182, 2802891,
2790591, 2790585,
51910421, 2794502, 12297, 2782215, 2782214, 2798591, 2798589, 2802685, 2810881, 2802695, 2798607, 2790411, 2782215,
102242069, 2338956, 598147, 2765060, 2797831, 2941194, 2941196, 2941199, 2859278, 2765064, 2670849, 2367711, 2281681,
1900699, 1757228, 1740809, 1781771, 1806464, 2277580, 2437350, 2756868, 2765060,
68687637, 2728958, 12295, 2716677, 2716676, 2720770, 2720767, 2720759, 2724855, 2733053, 2745348, 2745350, 2728965,
2720773, 2716678, 2716677,
85464853, 2782345, 196625, 2585739, 2589833, 2729080, 2782330, 2819196, 2876547, 2925708, 2970773, 2983066, 2938002,
2811003, 2765945, 2675843, 2589837, 2585740, 2585739,
68687637, 2516069, 28688, 2487381, 2499671, 2503769, 2528347, 2544732, 2540634, 2524260, 2511981, 2503797, 2495602,
2487405, 2487388, 2487381,
85464853, 2520064, 65542, 2454534, 2454530, 2581498, 2589693, 2589693, 2589693, 2589693, 2589693, 2589693, 2589693,
2589693, 2499585, 2470917, 2462726, 2454535, 2454534,
68687637, 2352183, 45094, 2323517, 2327599, 2352155, 2401297, 2372635, 2307129, 2339922, 2352219, 2352222, 2339926,
2327631, 2323526, 2323517,
85464853, 1930736, 65554, 1865217, 1865213, 1914349, 1934824, 1955300, 1988062, 1996254, 2000350, 1983969, 1967588,
1926636, 1889782, 1877501, 1869313, 1865218, 1865217,
51910421, 1881610, 32779, 1848852, 1848847, 1902079, 1914367, 1918463, 1910273, 1897989, 1865230, 1848854, 1848852,
35133205, 1861150, 16390, 1844771, 1844769, 1861144, 1865240, 1877528, 1844772, 1844771,
68687637, 1893780, 77845, 1815976, 1815968, 1910148, 1963392, 1975679, 1975679, 1942917, 1906059, 1844637, 1828259,
1820071, 1815977, 1815976,
186128149, 1828203, 122905, 1705320, 1733994, 1754483, 1754490, 1783154, 1803625, 1803614, 1799507, 1803602, 1819998,
1828196, 1824103, 1828202, 1856872, 1873245, 1881430, 1885532, 1881443, 1873257, 1893737, 1926503, 1946982, 1951081,
1852802, 1844611, 1840516, 1828224, 1815935, 1783165, 1754496, 1725827, 1734009, 1717617, 1705320,
51910421, 1672580, 12292, 1660288, 1676672, 1688967, 1684872, 1676681, 1676680, 1672580, 1668483, 1664386, 1660288,
68687637, 1590769, 61520, 1549792, 1566148, 1611169, 1607096, 1607106, 1611230, 1656290, 1570362, 1615426, 1586754,
1562178, 1529353, 1549792,
219682581, 1709030, 270354, 1438677, 1438677, 1438677, 1438677, 1438677, 1438677, 1438677, 1438677, 1438677, 1438677,
1438677, 1438677, 1438677, 1438677, 1438677, 1438677, 1438677, 1438677, 1438677, 1450964, 1500140, 1668083, 1799161,
1979359, 1983458, 1983461, 1795060, 1782772, 1778676, 1770485, 1766390, 1758201, 1741817, 1680374, 1594354, 1483753,
1438677, 1438677, 1438677, 1438677,
404231957, 1856439, 417845, 1438596, 1438596, 1438595, 1438595, 1442690, 1696688, 2012097, 2081735, 2155464, 2229193,
2221003, 2212813, 2204623, 2216913, 2278367, 2229208, 2208724, 2184146, 2184148, 2184149, 2204634, 2204635, 2204635,
2204635, 2204635, 2204635, 2204635, 2204635, 2204635, 2204635, 2204635, 2204635, 2204635, 2204635, 2204635, 2204635,
2204635, 2204635, 2204635, 2204635, 2204635, 2204635, 2204635, 2204635, 2204635, 2204635, 2204635, 2204635, 2204635,
2204635, 2204635, 2204635, 2204635, 2204635, 2204635, 2188248, 2155474, 2130900, 2122710, 2200550, 2180070, 2163682,
2061265, 2053080, 2077664, 2073575, 2077676, 2048991, 2036700, 1987546, 1803222, 1500069, 1438596,
51910421, 1517595, 114711, 1411076, 1419307, 1538090, 1632307, 1607731, 1439788, 1415193, 1402898, 1402885, 1411076,
119019285, 1582504, 217177, 1381839, 1402289, 1451396, 1549678, 1623389, 1733967, 1787215, 1803599, 1803599, 1783120,
1725779, 1660251, 1582441, 1496442, 1455509, 1422766, 1365470, 1385985, 1377789, 1369593, 1369567, 1381839,
135796501, 1771509, 462881, 1660890, 1763284, 1824729, 1910762, 1976310, 2082797, 2115563, 2136041, 2189287, 2238442,
2095085, 2033654, 1972212, 1886194, 1832925, 1751005, 1669086, 1550312, 1472499, 1353734, 1333270, 1329171, 1308676,
1509347, 1660890,
102242069, 1058199, 188565, 882122, 869759, 939361, 1082669, 1111331, 1246466, 1246468, 1242374, 1140003, 1082687,
931209, 878030, 960031, 976429, 960040, 939544, 910852, 886240, 882122,
119019285, 594307, 438322, 184715, 184697, 291161, 278881, 246130, 156036, 221591, 291241, 487846, 508326, 692642,
803216, 831864, 860511, 954705, 1036626, 971094, 860513, 840059, 786870, 197046, 184715,
538449685, 1037039, 1012049, 975409, 954928, 881198, 844334, 856619, 938531, 1024528, 995859, 807457, 741915, 967163,
1180130, 1327530, 1069534, 623097, 496108, 455150, 397812, 283126, 156151, 41452, 41450, 41447, 143860, 287219, 434673,
578015, 614877, 590307, 545254, 512490, 696816, 1151441, 1364382, 1290710, 979456, 774682, 762396, 991763, 1049098,
1049107, 913958, 864813, 909868, 950829, 995888, 1012274, 860729, 819778, 938561, 1028676, 1135176, 1630808, 1991346,
2052813, 1946290, 1852063, 1712782, 1344098, 832102, 750191, 733919, 521028, 353194, 263140, 160803, 46145, 25664,
144413, 242659, 328602, 480085, 590606, 647910, 725688, 729710, 733780, 733783, 741974, 754262, 746083, 750188, 754284,
1008217, 1466996, 1647231, 1794710, 1811095, 1774220, 1507939, 1368664, 1040960, 799304, 807491, 840250, 938546, 975409,
169350933, 909657, 860218, 49552, 49549, 98684, 139634, 291147, 577841, 581936, 762146, 885023, 995625, 1179961,
1450320, 1495377, 1540435, 1630543, 1720645, 1769791, 1765697, 1712455, 1593686, 1503576, 1392975, 1036595, 1016103,
831782, 586026, 323922, 258397, 123251, 49555, 49552,
152573717, 1040635, 983090, 987340, 1126604, 1294549, 1597677, 1720566, 1896694, 1925368, 2023681, 1978662, 1949993,
1937706, 2003226, 1962245, 1941755, 1925370, 1782008, 1536243, 1474786, 1167571, 938185, 676052, 434416, 282876, 188696,
57646, 139544, 487629, 987340,
47239367, 1734030, 61452, 1779078, 1758594, 1672588, 1672595, 1672603, 1799564, 1779078,
215011527, 1717680, 139322, 1639826, 1656205, 1774966, 1836419, 1844612, 1852808, 1832336, 1775017, 1734079, 1668576,
1652192, 1635802, 1623503, 1619407, 1615311, 1615311, 1627627, 1680868, 1697242, 1746359, 1861003, 1856904, 1852805,
1824119, 1729921, 1672583, 1639823, 1619352, 1578409, 1615310, 1615311, 1615312, 1627601, 1623503, 1623500, 1590695,
1639826,
80793799, 2511908, 40976, 2544663, 2515988, 2470945, 2470956, 2470963, 2479157, 2503727, 2516012, 2552861, 2556955,
2556953, 2548759, 2544663,
64016583, 2708495, 36869, 2683919, 2671634, 2675731, 2700307, 2728980, 2749458, 2749455, 2749450, 2696204, 2683919,
282120391, 2602031, 213036, 2479128, 2389048, 2442313, 2462800, 2483287, 2520156, 2548828, 2589788, 2614358, 2651204,
2663485, 2688055, 2708529, 2724908, 2806816, 2810905, 2819091, 2802700, 2786311, 2761731, 2733061, 2704389, 2634757,
2528268, 2479128, 2479129, 2483227, 2483228, 2515985, 2683907, 2765834, 2798604, 2810902, 2790428, 2716713, 2679857,
2634821, 2606164, 2585689, 2557018, 2511964, 2462800, 2442301, 2430003, 2458663, 2483228, 2483227, 2479129, 2479128);
        fn evalBezier(t: f32, v0: vec2f, v1: vec2f, v2: vec2f, v3: vec2f) -> vec2f { let v21 = 3.0 * (v2 - v1); let v10 = 3.0 * (v1 - v0); let v03 = (v0 - v3); return (((v21 - v10) - t * (v03 + v21)) * t + v10) * t + v0; }
        fn sig(x: f32) -> f32 { if (x < 0.0) { return -1.0; } return 1.0; }
        fn line(p: vec2f, a: vec2f, b: vec2f, wd_in: vec2f) -> vec2f { var wd = wd_in; let pa = p - a; let ba = b - a; let h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0); wd.y = min(wd.y, length(pa - h * ba)); wd.x *= max(sig(a.y - p.y) * sig(b.y - p.y), sig(pa.x - ba.x * pa.y / ba.y)); return wd; }
        fn bezier(p: vec2f, v0: vec2f, v1: vec2f, v2: vec2f, v3: vec2f, wd_in: vec2f, bo: f32) -> vec2f { var wd = wd_in; let ymi = min(min(v0.y, v1.y), min(v2.y, v3.y)); let yma = max(max(v0.y, v1.y), max(v2.y, v3.y)); if (p.y < ymi - bo || p.y > yma + bo) { return wd; } let num = 10; var a = v0; for (var i = 1; i < num; i = i + 1) { let t = f32(i) / f32(num - 1); let b = evalBezier(t, v0, v1, v2, v3); wd = line(p, a, b, wd); a = b; } return wd; }
        fn rgb(c: i32) -> vec3f { return vec3f(f32((c >> 0) & 255), f32((c >> 8) & 255), f32((c >> 16) & 255)); }
        fn getNode(id: i32) -> vec2f { let d = kPathData[id]; return vec2f(f32(d & 4095), f32((d >> 12) & 2047)); }
        struct VertexOutput { @builtin(position) position: vec4f }
        @vertex fn vs_main(@builtin(vertex_index) idx: u32) -> VertexOutput { var pos = array<vec2f, 6>(vec2f(-1.0,-1.0), vec2f(1.0,-1.0), vec2f(-1.0,1.0), vec2f(-1.0,1.0), vec2f(1.0,-1.0), vec2f(1.0,1.0)); var out: VertexOutput; out.position = vec4f(pos[idx], 0.0, 1.0); return out; }
        @fragment fn fs_main(@builtin(position) fragCoord: vec4f) -> @location(0) vec4f {
            let flippedFragCoordY = uniforms.iResolution.y - fragCoord.y;
            var uv = (2.0 * vec2f(fragCoord.x, flippedFragCoordY) - uniforms.iResolution.xy) / uniforms.iResolution.x;
            uv = uv * uniforms.zoomScale + uniforms.panOffset;
            var p = uv; p.x = 1292.0 + 1280.0 * p.x; p.y = 701.0 - 1280.0 * p.y;
            let px = uniforms.zoomScale * 2.0 * 1280.0 / uniforms.iResolution.x; let bo = 1.25 * px;
            var col = rgb(0x895A04);
            col += vec3f(100.0, 75.0, 25.0) * (smoothstep(7.0, 6.0, length(p - vec2f(980.0, 1120.0))) + smoothstep(4.0, 3.0, length(p - vec2f(890.0, 1150.0))) + smoothstep(4.0, 3.0, length(p - vec2f(790.0, 1040.0))) + smoothstep(6.0, 5.0, length(p - vec2f(2470.0, 230.0))));
            var pathDataOffset: i32 = 0;
            for (var j: i32 = 0; j < kNumPaths; j = j + 1) {
                let pathInfo = kPathData[pathDataOffset + 0]; let pathNumBeziers = pathInfo >> 24; let pathColor = pathInfo & 0x00ffffff;
                let pathBBox = vec4f(getNode(pathDataOffset + 1), getNode(pathDataOffset + 2)); pathDataOffset = pathDataOffset + 3;
                let dis = abs(p - pathBBox.xy) - pathBBox.zw;
                if (max(dis.x, dis.y) < bo) {
                    var sd = vec2f(1.0, 10000.0); var offset_idx: i32 = pathDataOffset; var v0 = getNode(offset_idx + 0);
                    for (var i: i32 = 0; i < pathNumBeziers; i = i + 1) { let v1 = getNode(offset_idx + 1); let v2 = getNode(offset_idx + 2); let v3 = getNode(offset_idx + 3); sd = bezier(p, v0, v1, v2, v3, sd, bo); v0 = v3; offset_idx = offset_idx + 3; }
                    var mixWeight = 0.0; if (sd.x < 0.0) { mixWeight = 1.0; } else { mixWeight = smoothstep(bo, 0.0, sd.y); }
                    col = mix(col, rgb(pathColor), mixWeight);
                }
                pathDataOffset = pathDataOffset + (1 + 3 * pathNumBeziers);
            }
            col *= smoothstep(2.0, 0.0, abs(p.y - 704.0) - 690.0); return vec4f(col / 255.0, 1.0);
        }
        `;

            const audioComputeWgsl = `
        @group(0) @binding(0) var<storage, read_write> audioOutput: array<vec2f>;
        const kTau: f32 = 6.28318530718; const kMusicLength: i32 = 1573; const kMusic = array<i32, 1573>(116532, 503433019, 116544, 503433028, 116544, 503433012, 503433024, 116539, 503433028, 116544, 503433012, 503433024,
116539, 503433028, 116544, 503433012, 503433019, 116544, 503374668, 116548, 116544, 251716430, 251716432, 116532,
251716428, 251833171, 116539, 116544, 503433028, 116544, 251716432, 251774798, 116531, 503433043, 116539, 116543,
503433038, 116543, 116546, 503374668, 116529, 251716425, 251774781, 116536, 174928, 503433024, 116541, 251716428,
251891531, 116536, 503433028, 116543, 503433031, 116548, 116555, 503433033, 116537, 503433035, 116549, 116544,
503316556, 116556, 116553, 251716430, 251774791, 116536, 503433036, 116548, 116544, 503374670, 116551, 251716432,
251774801, 116534, 503374673, 116541, 116546, 251716432, 251774793, 58190, 116549, 251716428, 251891534, 116539,
503433026, 116543, 503433026, 116551, 58188, 251716430, 251716432, 116532, 251716428, 251774779, 116544, 174931,
503433028, 116551, 251716432, 251774779, 116558, 503433043, 116543, 503433038, 116546, 503374668, 116541, 251716425,
251774793, 233284, 233280, 503374667, 251716428, 251891527, 116536, 503433023, 116539, 503433028, 116543, 251716423,
251774777, 116553, 503549760, 233285, 116555, 503374668, 251716430, 251774776, 116551, 503549760, 233284, 116556,
503374670, 251716432, 251780937, 116534, 66166604, 67198801, 370205521, 116541, 116546, 251716432, 251716430, 116527,
251716428, 252008268, 116532, 503433019, 116544, 503433024, 116548, 503433012, 503433019, 116544, 503374672, 116548,
116544, 251716433, 251774803, 116532, 503374675, 58204, 116544, 116539, 251716442, 251716435, 58204, 116548,
116544, 251716445, 251774803, 116575, 116531, 503374675, 116543, 116539, 251716437, 251716435, 116546, 116543,
251716433, 251774800, 116529, 503374672, 58200, 116536, 116532, 251716439, 251716432, 58200, 116544, 116541,
251716442, 251774800, 116572, 116536, 503433023, 116548, 58192, 251716433, 251774795, 116551, 58192, 251716430,
251774781, 116556, 503433028, 116544, 116556, 503433028, 58188, 116553, 251716427, 251774793, 116537, 503433029,
116544, 116555, 503433033, 116549, 58187, 251716428, 251774798, 116534, 503433026, 58190, 116541, 251716432,
251716430, 116549, 116546, 251716432, 251774779, 233294, 503433026, 116551, 503374672, 116551, 116555, 251716433,
251780940, 116532, 66166608, 67198803, 370205523, 58204, 116539, 116544, 251716442, 251774788, 58195, 116551,
58204, 251716445, 251774815, 116531, 116563, 503433019, 116543, 58195, 251716437, 251774786, 58195, 116543,
251716433, 251774769, 116560, 503433016, 58200, 58192, 116541, 251716439, 251774784, 116541, 58192, 58200,
251716442, 251774776, 58204, 58192, 251716433, 251774788, 116543, 58192, 251716430, 251774791, 116548, 58188,
251716427, 251774777, 116553, 503433021, 116544, 58185, 251716427, 251774784, 116549, 58188, 251716430, 251774776,
116551, 503433024, 116556, 116548, 503374670, 116551, 251716432, 251774774, 174926, 503433026, 116541, 251716430,
251774789, 116546, 58190, 251716428, 252008268, 116532, 503433024, 116539, 503433028, 116544, 503433012, 503433024,
116539, 503433024, 116548, 503433012, 503433024, 116539, 503433028, 58188, 116544, 251716430, 251716432, 116520,
251716428, 251833171, 116527, 116532, 503433012, 116536, 251716432, 251774798, 116515, 503433043, 116534, 116539,
503433038, 116539, 116543, 503374668, 116517, 251716425, 251833168, 116541, 116536, 503433024, 116541, 251716428,
251774764, 233291, 503433016, 116531, 503433019, 58188, 116536, 251716427, 251774793, 116525, 503433035, 116532,
116537, 503374668, 116541, 116537, 251716430, 251774791, 116524, 503433036, 116532, 116536, 503433016, 116539,
58190, 251716432, 251774762, 122697, 66166604, 67198801, 370263862, 58193, 116529, 251716432, 251774774, 116537,
58190, 251716428, 251774755, 233294, 503433014, 116539, 503433019, 116543, 58188, 251716430, 251774760, 58192,
251716428, 251833171, 174938, 116532, 116527, 503433016, 116532, 251716432, 251774795, 116558, 116527, 503433043,
116570, 116534, 116539, 503433038, 116539, 116543, 503374668, 116529, 251716425, 251774805, 116536, 116541,
503433024, 116541, 58187, 58199, 251716440, 58188, 251891539, 233287, 116524, 503549755, 233267, 503433031,
503433033, 116537, 503549765, 233280, 116555, 503374668, 251716430, 251774791, 116536, 503433036, 233287, 233280,
503374670, 251716432, 251780937, 116534, 66166604, 67198801, 370205521, 116549, 116541, 251716432, 251716430, 116527,
251716428, 251904068, 350028, 116532, 503433024, 116539, 503433028, 116544, 503433012, 503433019, 116544, 503374672,
116544, 116548, 251716433, 251774803, 116532, 116560, 503374684, 58195, 116544, 116539, 251716442, 251774788,
116544, 58195, 58204, 251716445, 251774815, 116531, 116563, 503374675, 116539, 116543, 251716437, 251716435,
116543, 116546, 251716433, 251774800, 116529, 116556, 503374672, 58200, 116541, 116536, 251716439, 251716432,
58200, 116541, 116544, 251716442, 251774800, 116572, 116536, 503374672, 116548, 116543, 251716433, 251716432,
116548, 116551, 251716430, 251774796, 116537, 503433036, 116549, 116544, 503374668, 116553, 116549, 251716427,
251774793, 116536, 503433035, 116548, 116543, 503374667, 116548, 116551, 251716428, 251774789, 116558, 116534,
503374670, 116541, 116546, 251716432, 251716430, 116546, 116549, 251716432, 251891531, 233294, 116539, 503433031,
116546, 503374672, 116551, 116555, 251716433, 251780940, 116520, 66166608, 67198803, 370205523, 116527, 116532,
58204, 251716442, 251774772, 116536, 58204, 58195, 251716445, 251774803, 116575, 116519, 503433011, 58195,
116527, 251716437, 251716435, 116531, 116534, 251716433, 251774757, 116556, 116560, 503374680, 58192, 116541,
116536, 251716439, 251716432, 58200, 116544, 116541, 251716442, 251716432, 58204, 116524, 251716433, 251716432,
116539, 116536, 251716430, 251716428, 116539, 116543, 251716427, 251774793, 116525, 503374665, 116532, 116537,
251716427, 251716428, 116537, 116541, 251716430, 251774791, 116524, 503433036, 116532, 116536, 503374670, 116536,
116539, 251716432, 251774762, 174926, 174921, 503433009, 116537, 251716430, 251774767, 61253, 60863561, 61897038,
129033036, 251774760, 350020, 350028, 503433007, 116532, 503433016, 116532, 503433000, 503433012, 116527, 503374668,
116536, 116532, 251716430, 251716432, 116532, 251716428, 251833171, 116539, 116544, 503433024, 116548, 251716432,
251774798, 116531, 503491418, 116539, 116543, 503433026, 116543, 251716439, 251716440, 116529, 251716439, 251774781,
116544, 58200, 251716435, 251774784, 116548, 58192, 251716433, 251774779, 350035, 503433026, 116551, 503433035,
116551, 503433033, 116537, 503433029, 116544, 58197, 251716435, 251774793, 116549, 58193, 251716428, 251774776,
58195, 251716433, 251774788, 116543, 233296, 503433031, 116548, 503374661, 116534, 251716420, 251716421, 116541,
116546, 251716423, 251774789, 58185, 116546, 251716432, 251774779, 350030, 503433026, 116543, 503433031, 116546,
503433000, 167810911, 167810909, 167810908, 116527, 116532, 167810906, 167810904, 167888692, 116536, 38743, 167810901,
167810899, 167810897, 116519, 167810896, 167810894, 167810892, 116527, 116531, 167810891, 167810889, 167810887, 116531,
116534, 167810885, 167810884, 167810882, 116517, 167810880, 167810879, 167888684, 116529, 38720, 167810882, 167810884,
167888689, 38725, 116532, 167810887, 167810889, 167888684, 38731, 167810892, 167810894, 167888696, 116532, 38736,
167810897, 167810899, 167810901, 116539, 116536, 167810903, 167810904, 168005449, 116525, 503433017, 116532, 503433021,
116537, 116560, 116565, 503549774, 233299, 116524, 503433016, 116531, 503433040, 116536, 116539, 503433002,
116553, 116561, 503433009, 116534, 251716432, 251774774, 116537, 58190, 251716428, 251774755, 350021, 350030,
503433019, 116534, 503433019, 116543, 503433036, 116520, 116568, 503433012, 116527, 116556, 116568, 503433016,
116568, 116556, 116532, 503433048, 116556, 116519, 503374668, 58200, 116527, 116531, 251716430, 58202,
251716428, 58200, 116531, 116534, 251716427, 58199, 251716440, 58188, 116517, 251716430, 251774764, 58192,
116529, 251716433, 251716435, 116532, 116529, 251716437, 251716435, 116524, 251716447, 251774776, 58205, 116531,
251716444, 251774779, 116536, 58202, 251716440, 251774765, 58197, 251716435, 251716433, 116532, 116537, 251716435,
251716437, 116537, 116541, 251716439, 251774764, 58200, 251716439, 251774772, 116536, 58200, 251716435, 251774776,
116539, 58193, 251716432, 251774762, 116558, 503433009, 58185, 116534, 251716427, 251716428, 116534, 116537,
251716430, 251774795, 116551, 116527, 503433036, 116553, 116539, 116534, 503433023, 116539, 116555, 116558,
503433000, 116560, 116572, 503433052, 116527, 116560, 116532, 503433052, 116560, 116532, 116536, 503433040,
116572, 116519, 503374672, 58204, 116527, 116531, 251716433, 58205, 251716444, 58192, 116531, 116534,
251716430, 58202, 251774808, 116556, 116517, 503374680, 116524, 116529, 251716439, 251716440, 116529, 116532,
251716435, 251716432, 116524, 251716433, 251716435, 116531, 116536, 251716437, 251716435, 116536, 116539, 251716432,
251774796, 116525, 503433017, 58195, 116532, 251716433, 251774777, 116541, 58192, 251716430, 251774764, 58188,
251716427, 251774772, 116536, 58188, 251716423, 251774776, 116539, 58181, 251716420, 251774762, 58181, 251716420,
251774769, 116534, 58178, 251716413, 251774774, 116537, 58175, 251716416, 251774767, 233282, 503549750, 233275,
503374665, 251716427, 251716428, 116541, 251716425, 251833168, 233289, 233284, 755032908, 251774795, 116539, 503433043,
233287, 233282, 503433035, 503374668, 116537, 251716427, 251774793, 233285, 233280, 503374667, 251716428, 251774776,
233287, 503549764, 233280, 503374665, 251716427, 251774781, 58188, 251716425, 251891529, 233284, 174928, 755032908,
251774779, 116555, 503549762, 116563, 233287, 503433035, 503433017, 58188, 251716427, 251891525, 233280, 116553,
503374667, 251716428, 251774779, 233294, 503549762, 233279, 503374668, 251716430, 251774784, 58192, 251716428,
251774788,
116551, 184147, 66228060, 437372743, 116556, 251716442, 58192, 251774798, 116567, 116543, 503439187, 233291,
233287, 66166620, 437378894, 66166615, 437378892, 116541, 66166613, 437372753, 116548, 116544, 503374675, 116551,
116548, 251716437, 251774783, 350039, 503549764, 233287, 1006749497, 251716425, 251716437, 116544, 116549, 251716435,
251716433, 116549, 116553, 251716432, 251891539, 116536, 503549764, 184391, 755032903, 251716425, 368441, 66412349,
185656139, 251716428, 251716430, 251716432, 251716433, 252358483, 718655, 16443202, -1290680524, 503433019, 116544,
503433024,
116548, 503433012, 503433019, 116544, 503433028, 116544, 503433012, 503433019, 116544, 503433028, 116544, 503433012,
503433019, 116544, 503433024, 116548, 58188, 251716430, 251774760, 58192, 251716428, 251774767, 116532, 174931,
503433012, 116536, 251716432, 251774798, 116515, 503433014, 116539, 116563, 503433019, 116543, 116558, 503432997,
58188, 251716425, 251774776, 116541, 174928, 503433021, 116544, 251716428, 251774764, 233291, 503433011, 116536,
503374668, 116539, 116536, 251716427, 251774793, 116525, 503433012, 116537, 116555, 503433017, 58188, 116541,
251716430, 251774764, 116551, 503433036, 116532, 116536, 503433019, 116536, 58190, 251716432, 251774762, 122697,
66166604, 67198801, 370263857, 116534, 58193, 251716432, 251774777, 116534, 58190, 251716428, 251774755, 233294,
503433019, 116534, 503433023, 58188, 116539, 251716430, 251774760, 58192, 251716428, 251774772, 174938, 174931,
116527, 503433016, 116532, 251716432, 251774798, 116555, 116527, 503433043, 116570, 116539, 116534, 503433038,
116543, 116539, 503374668, 116529, 251716425, 251774781, 116536, 116565, 503433024, 116541, 58187, 58199,
251716428, 58200, 251774764, 233287, 233299, 503549755, 233267, 503433031, 503433017, 116553, 503433035, 116549,
116544, 503433029, 58188, 116553, 251716430, 251774791, 116536, 503433036, 233287, 233280, 503374670, 251716432,
251780937, 116534, 66166604, 67198801, 370205521, 116549, 116541, 251716432, 251716430, 116527, 251716428, 251904068,
116532, 350028, 503433024, 116539, 503433028, 503433012, 503433024, 116539, 503433028, 58192, 251716433, 251774800,
116532, 116563, 503374675, 58204, 116539, 116544, 251716442, 251716435, 58204, 116544, 116548, 251716445,
251774803, 116575, 116531, 503374675, 116543, 116539, 251716437, 251716435, 116546, 116543, 251716433, 251774796,
116560, 116529, 503374672, 58200, 116536, 116541, 251716439, 251716432, 58200, 116541, 116544, 251716442,
251774800, 116572, 116536, 503433028, 58192, 116543, 251716433, 251774791, 116548, 58192, 251716430, 251774777,
116556, 503433036, 116544, 116549, 503374668, 116549, 116553, 251716427, 251774793, 116536, 503433035, 116543,
116548, 503374667, 116548, 116551, 251716428, 251774789, 116558, 116534, 503374670, 116541, 116546, 251716432,
251716430, 116546, 116549, 251716432, 251891531, 233294, 116539, 503433026, 116551, 503374672, 116551, 116555,
251716433, 251780940, 116520, 66166608, 67198803, 370263855, 116532, 58195, 58204, 251716442, 251716444, 116536,
116532, 58195, 251716445, 251774759, 116563, 116575, 503374675, 116534, 116539, 251716437, 251716435, 116543,
116539, 251716433, 251774757, 116556, 116560, 503433016, 116532, 58192, 58200, 251716439, 251716440, 116541,
116536, 58192, 251716442, 251716432, 116524, 58204, 251716433, 251774776, 116531, 58192, 251716430, 251774776,
116539, 58188, 251716427, 251774777, 116553, 503433035, 233280, 233285, 503374668, 251716430, 251774791, 116536,
503549760, 233284, 174924, 755032907, 251774793, 116537, 503433035, 233285, 233280, 503374668, 251716430, 251891527,
116536, 503549764, 233280, 503374680, 58188, 251716427, 58199, 251774793, 116565, 116525, 503433047, 116555,
233268, 233273, 503374680, 58188, 251716442, 58190, 251774791, 116563, 116524, 503433036, 116568, 233268,
233275, 503374670, 58202, 251716432, 58204, 251774801, 116573, 116522, 503374673, 58205, 116529, 116537,
251716432, 58204, 251716442, 58190, 116527, 251716440, 58188, 252008280, 350028, 116520, 503433024, 116539,
503433028, 116544, 503433012, 503433024, 116539, 503433028, 116544, 503433012, 503433019, 116544, 503433028, 116544,
503433028, 116551, 503549772, 233287, 503377742, 60863568, 190899025, 251780947, 54635095, 56718426, 55656287,
336709471,
503433055, 503439182, 54635091, 56718423, 55656287, 336651103, 251716449, 251716447, 251716445, 251780944, 54635091,
56718423,
55656284, 336709468, 503433052, 503439177, 54635084, 56718416, 55656284, 336651100, 251716445, 251716444, 251716442,
252026697,
53832524, 56964433, 55902296, 1344315204, 35683399, 36723020, 95459143, 167810885, 167810884, 167810880, 167810875,
167810873,
167810868, 168161071, 1678090038, 349999, 32866107, 33906495, 1444005691, 116544, 700200, 700207, 503433024, 116548,
503433031, 116548, 503433036, 116551, 503433036, 116560, 503433040, 116563, 503684940, 350016, 16093008, 17137491,
17133400);
        fn fm(fc: f32, fm_f: f32, im: f32, t: f32) -> f32 { return sin(kTau * fc * t + im * sin(kTau * fm_f * t)); }
        fn note2freq(x: f32) -> f32 { return 440.0 * exp2((x - 69.0) / 12.0); }
        fn piano(k: f32, t: f32, s: f32, v: f32) -> vec2f { if (t > 5.0 || t < 0.0) { return vec2f(0.0); } let nd = k - 66.0; let d = 0.00035 * nd * nd * nd; let f = note2freq(k + d / 100.0); let B = 0.0002 + exp(-0.07 * k - 6.5) + exp(0.09 * k - 15.0); var y = vec2f(0.0); for (var n = 1; n < 25; n = n + 1) { let n1 = f32(n); let n2 = f32(n * n); let fn_h = n1 * f * sqrt(1.0 + B * n2); if (fn_h > 48000.0 / 2.0) { break; } var am = 1.0; let strike = 1.0 / 7.0 - 0.04 / (1.0 + exp(0.15 * (k - 40.0))) - 0.08 / (1.0 + exp(-0.15 * (k - 90.0))); am *= abs(sin(n1 * 0.5 * kTau * strike)); var re = 1.8 + 1.2 * clamp((60.0 - k) / (60.0 - 36.0), 0.0, 1.0); re += 0.8 * exp2(-10.0 * t); am /= pow(n1, 4.0 - re * v); let ka = 0.05 * sqrt(f); let kb = (2.0 + 0.2 * 0.01 * f) * 1e-6; let at = exp(-(ka + kb * fn_h * fn_h) * 0.14 * (vec3f(2.0, 1.9, 2.1) * t + 8.0 * max(t - s, 0.0))); let mi = 0.5 * (0.05 + 1.0 * clamp((117.0 - k) / 24.0, 0.0, 1.0)) * exp2(-25.0 * t); let de1 = 1.0004 + 0.0002 * v; let de2 = 1.0003 + 0.0003 * v; let de3 = 1.0007 + 0.0004 * v; y += vec2f(0.8, 0.2) * v * am * fm(fn_h / de1, 2.0 * fn_h / de1, mi, t + 0.11 * n1) * at.x; y += vec2f(0.2, 0.8) * v * am * fm(fn_h * de2, 2.0 * fn_h * de2, mi, t + 0.07 * n1) * at.y; if (k > 53.0) { y += vec2f(0.3, 0.3) * v * am * fm(fn_h * de3, 2.0 * fn_h * de3, mi, t + 0.17 * n1) * at.z; } } y += 0.04 * v * clamp((62.0 - k) / 12.0, 0.0, 1.0) * sin(kTau * f * 16.1 * t) * exp(-20.0 * t); y += 0.4 * v * exp2(-144.0 * t) * vec2f(sin(kTau * f / 2.01 * t), cos(kTau * f / 1.99 * t)); return y * min(t / 0.0002, 1.0); }
        @compute @workgroup_size(256) fn cs_main(@builtin(global_invocation_id) id: vec3u) { let idx = id.x; if (idx >= ${kNumSamples}u) { return; } let t = f32(idx) / 48000.0; var y = vec2f(0.0); var b = 0; for (var i = 0; i < kMusicLength; i = i + 1) { let dsk = kMusic[i]; let d = (dsk >> 20) & 0xfff; let s = (dsk >> 8) & 0xfff; let k = (dsk >> 0) & 0x07f; b += d; let tps = 940.0; var bt = f32(b) / tps; bt += 0.006 * sin(f32(i) * 56124.0); if (bt > t) { break; } if (t - bt > 5.0) { continue; } let v = 0.85 + 0.15 * sin(f32(i) * 6731.0); y += piano(f32(k), t - bt, f32(s) / tps, v); } audioOutput[idx] = y * 0.3; }
        `;

            // GPU 并行音频解算启动
            const gpuAudioBuffer = device.createBuffer({ size: kNumSamples * 8, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
            const gpuReadBuffer = device.createBuffer({ size: kNumSamples * 8, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
            const audioModule = device.createShaderModule({ code: audioComputeWgsl });
            const computePipeline = device.createComputePipeline({ layout: 'auto', compute: { module: audioModule, entryPoint: 'cs_main' } });
            const computeBindGroup = device.createBindGroup({ layout: computePipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: gpuAudioBuffer } }] });

            const computeEncoder = device.createCommandEncoder();
            const computePass = computeEncoder.beginComputePass();
            computePass.setPipeline(computePipeline); computePass.setBindGroup(0, computeBindGroup);
            computePass.dispatchWorkgroups(Math.ceil(kNumSamples / 256)); computePass.end();
            computeEncoder.copyBufferToBuffer(gpuAudioBuffer, 0, gpuReadBuffer, 0, kNumSamples * 8);
            device.queue.submit([computeEncoder.finish()]);

            await gpuReadBuffer.mapAsync(GPUMapMode.READ);
            const pcmData = new Float32Array(gpuReadBuffer.getMappedRange().slice());
            gpuReadBuffer.unmap();

            // 渲染管线配置
            const renderModule = device.createShaderModule({ code: renderWgsl });
            const renderPipeline = device.createRenderPipeline({
                layout: 'auto', vertex: { module: renderModule, entryPoint: 'vs_main' },
                fragment: { module: renderModule, entryPoint: 'fs_main', targets: [{ format }] }
            });
            const uniformBuffer = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
            const renderBindGroup = device.createBindGroup({ layout: renderPipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: uniformBuffer } }] });

            // 初始内置音频载入
            (function initBuiltInAudio() {
                STATE.audioContext = new (window.AudioContext || window.webkitAudioContext)({ sampleRate: kSampleRate });
                const audioBuffer = STATE.audioContext.createBuffer(2, kNumSamples, kSampleRate);
                audioBuffer.getChannelData(0).set(pcmData.filter((_, idx) => idx % 2 === 0));
                audioBuffer.getChannelData(1).set(pcmData.filter((_, idx) => idx % 2 === 1));

                STATE.audioSource = STATE.audioContext.createBufferSource();
                STATE.audioSource.buffer = audioBuffer; STATE.audioSource.loop = true;
                STATE.audioSource.connect(STATE.audioContext.destination);
                STATE.audioSource.start();

                const toggleBtn = document.getElementById('btn-toggleMusic');
                if (STATE.audioContext.state === 'suspended') {
                    STATE.isAudioPlaying = false; if (toggleBtn) toggleBtn.innerText = '▶️ 播放音乐';
                } else {
                    STATE.isAudioPlaying = true; if (toggleBtn) toggleBtn.innerText = '⏸️ 暂停音乐';
                }
            })();

            const startTime = performance.now();

            function render() {
                if (STATE.stopWebGPURender) return;
                const targetWidth = Math.floor(window.innerWidth * CONFIG.scaleFactor);
                const targetHeight = Math.floor(window.innerHeight * CONFIG.scaleFactor);
                if (canvas.width !== targetWidth || canvas.height !== targetHeight) { canvas.width = targetWidth; canvas.height = targetHeight; }

                const uniformData = new Float32Array([canvas.width, canvas.height, 1.0, (performance.now() - startTime) / 1000.0, STATE.zoomScale, 0.0, STATE.panOffset[0], STATE.panOffset[1]]);
                device.queue.writeBuffer(uniformBuffer, 0, uniformData);

                const commandEncoder = device.createCommandEncoder();
                const renderPass = commandEncoder.beginRenderPass({ colorAttachments: [{ view: context.getCurrentTexture().createView(), clearValue: { r: 0, g: 0, b: 0, a: 0 }, loadOp: 'clear', storeOp: 'store' }] });
                renderPass.setPipeline(renderPipeline); renderPass.setBindGroup(0, renderBindGroup);
                renderPass.draw(6); renderPass.end();
                device.queue.submit([commandEncoder.finish()]);
                requestAnimationFrame(render);
            }
            requestAnimationFrame(render);
        }

        initWebGPULandscape();
    })();
}

// ========================================================
// 卸载与清理函数：清除所有印记，还原页面
// ========================================================
function closeWallpaperEngine() {
    const STATE = window.WALLPAPER_STATE;
    if (STATE) {
        STATE.stopWebGPURender = true;

        // --- 1. 销毁 WebGPU 资源 ---
        if (STATE.gpuAudioBuffer) STATE.gpuAudioBuffer.destroy();
        if (STATE.gpuReadBuffer) STATE.gpuReadBuffer.destroy();
        if (STATE.uniformBuffer) STATE.uniformBuffer.destroy();
        // 如果有其他 Buffer 或 Texture 也请一并调用 .destroy()

        // --- 2. 销毁音频资源 ---
        if (STATE.audioSource) { try { STATE.audioSource.stop(); } catch (e) { } STATE.audioSource = null; }
        if (STATE.audioContext) { STATE.audioContext.close(); STATE.audioContext = null; }
        if (STATE.customAudio) { STATE.customAudio.pause(); STATE.customAudio.remove(); STATE.customAudio = null; }
    }
    // 移除事件监听器，避免内存泄漏
    if (window.wallpaperHandlers) {
        window.removeEventListener('keydown', window.wallpaperHandlers.keydown);
        window.removeEventListener('keyup', window.wallpaperHandlers.keyup);
        window.removeEventListener('wheel', window.wallpaperHandlers.wheel);
        window.removeEventListener('mousemove', window.wallpaperHandlers.mousemove);
    }

    // 移除注入的 DOM 节点
    ['universal-wallpaper-canvas', 'wallpaper-universal-container', 'pubg-hint-panel', 'wallpaper-control-bar', 'wallpaper-transparent-helper', 'pubg-scrollbar-killer'].forEach(id => {
        const el = document.getElementById(id);
        if (el) el.remove();
    });

    // 彻底重置全局状态
    window.WALLPAPER_STATE = null;
    // 在 closeWallpaperEngine 内部加入：
    if (window.wallpaperMutationObserver) {
        window.wallpaperMutationObserver.disconnect();
        window.wallpaperMutationObserver = null;
    }
    console.log('🧹 壁纸控制终端已安全关闭并从当前页面卸载。');
}