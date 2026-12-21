import { NotificationService } from '../services/notification.service';
      export class NotificationController {
        private notifyService = new NotificationService();
        async create() {
          return this.notifyService.send("Hello");
        }
      }