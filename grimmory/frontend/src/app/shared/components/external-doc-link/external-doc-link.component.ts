import {ChangeDetectionStrategy, Component, Input} from '@angular/core';
import {Tooltip} from '@openng/optimus-ui/tooltip';

export type DocType = 'kobo' | 'opds' | 'metadataManager' | 'koReader' | 'email'
  | 'amazonCookie' | 'fetchConfig' | 'hardcover' | 'taskManagement' | 'fileNamePatterns'
  | 'authentication';

@Component({
  selector: 'app-external-doc-link',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Tooltip],
  template: `
    <i class="pi pi-external-link external-link-icon"
       [pTooltip]="tooltip"
       [tooltipPosition]="tooltipPosition"
       [style.font-size]="size"
       (click)="openLink()"
       (keydown.enter)="openLink()"
       role="button"
       tabindex="0"
       style="cursor: pointer;">
    </i>
  `,
  styles: [`
    .external-link-icon {
      color: var(--color-primary) !important;
    }
  `]
})
export class ExternalDocLinkComponent {
  private readonly BASE_URL = 'https://github.com/opisaac9001/Enve-Library/blob/main/enve/GUIDE.md';

  private readonly DOC_URLS: Record<DocType, string> = {
    kobo: `${this.BASE_URL}#kobo`,
    opds: `${this.BASE_URL}#opds`,
    metadataManager: `${this.BASE_URL}#metadata`,
    koReader: `${this.BASE_URL}#koreader`,
    email: `${this.BASE_URL}#email-setup`,
    amazonCookie: `${this.BASE_URL}#metadata`,
    hardcover: `${this.BASE_URL}#metadata`,
    fetchConfig: `${this.BASE_URL}#metadata`,
    taskManagement: `${this.BASE_URL}#task-manager`,
    fileNamePatterns: `${this.BASE_URL}#metadata`,
    authentication: `${this.BASE_URL}#accounts`
  };

  @Input() docType!: DocType;
  @Input() tooltip: string = 'View documentation';
  @Input() tooltipPosition: 'top' | 'bottom' | 'left' | 'right' = 'right';
  @Input() size: string = '1rem';

  openLink(): void {
    const url = this.DOC_URLS[this.docType];
    if (url) {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  }
}
