import {Service} from '@angular/core';

@Service()
export class FaviconService {
  private currentUrl?: string;

  private readonly svgTemplate = (startColor: string, endColor: string) => `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <defs>
    <linearGradient id="bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="${startColor}"/>
      <stop offset="100%" stop-color="${endColor}"/>
    </linearGradient>
  </defs>
  <rect width="512" height="512" rx="96" fill="url(#bg)"/>
  <g
    transform="translate(88, 88) scale(14)"
    fill="none"
    stroke="#1c1513"
    stroke-width="1.6"
    stroke-linecap="round"
    stroke-linejoin="round"
  >
    <path d="M12 8.6C10 7 7 6.4 3 6.7v11.6c4-.3 7 .3 9 1.9"/>
    <path d="M12 8.6c2-1.6 5-2.2 9-1.9v11.6c-4-.3-7 .3-9 1.9"/>
    <path d="M12 8.6v11.6"/>
    <path d="M12 2.2c.9 1 1.5 1.9 1.5 2.7a1.5 1.5 0 0 1-3 0c0-.8.6-1.7 1.5-2.7Z" fill="#1c1513" stroke="none"/>
  </g>
</svg>
  `;

  updateFavicon(startColor: string, endColor: string) {
    const svg = this.svgTemplate(startColor, endColor);
    const blob = new Blob([svg], {type: 'image/svg+xml'});
    const url = URL.createObjectURL(blob);

    if (this.currentUrl) {
      URL.revokeObjectURL(this.currentUrl);
    }

    let favicon = document.querySelector("link[rel~='icon'][type='image/svg+xml']") as HTMLLinkElement;
    if (!favicon) {
      favicon = document.createElement('link');
      favicon.rel = 'icon';
      document.head.appendChild(favicon);
    }

    favicon.type = 'image/svg+xml';
    favicon.href = url;
    this.currentUrl = url;
  }
}
