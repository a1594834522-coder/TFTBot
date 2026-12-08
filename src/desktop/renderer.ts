import { createApp } from 'vue';
import './desktop.css';
import './overlay-window.css';
document.documentElement.classList.toggle('overlay-surface',['#overlay','#augment-overlay','#live-tracker','#live-battle'].includes(location.hash));
const view=location.hash==='#overlay-design'?await import('./OverlayDesignPreview.vue'):
  location.hash==='#live-tracker'?await import('./LiveTrackerApp.vue'):
  location.hash==='#live-battle'?await import('./LiveBattleApp.vue'):
  location.hash==='#augment-overlay'?await import('./AugmentOverlayApp.vue'):
  location.hash==='#overlay'?await import('./OverlayApp.vue'):await import('./DesktopApp.vue');
// HUD windows forward console errors to the main-process diagnostics log.
window.addEventListener('unhandledrejection',event=>console.error('[renderer] unhandled rejection',event.reason));
const app=createApp(view.default);
app.config.errorHandler=(error,_instance,info)=>console.error('[renderer]',info,error);
app.mount('#app');
