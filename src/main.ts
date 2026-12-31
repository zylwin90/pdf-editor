import './assets/main.css';

import { createApp } from 'vue';
import App from './App.vue';

function preventPageZoom(event: Event) {
  event.preventDefault();
}

document.addEventListener('gesturestart', preventPageZoom, { passive: false });
document.addEventListener('gesturechange', preventPageZoom, { passive: false });
document.addEventListener(
  'touchmove',
  (event) => {
    if (event.touches.length > 1) event.preventDefault();
  },
  { passive: false },
);

createApp(App).mount('#app');
