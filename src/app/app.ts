import { ChangeDetectionStrategy, Component } from '@angular/core';
import { WalletDashboardComponent } from './features/dashboard/wallet-dashboard.component';

@Component({
  selector: 'app-root',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [WalletDashboardComponent],
  template: `<app-wallet-dashboard />`,
})
export class App {}
