import { UserService } from '../services/user.service';
      export class UserController {
        private userService = new UserService();
        async getUser() {
          return this.userService.findUser("1");
        }
      }