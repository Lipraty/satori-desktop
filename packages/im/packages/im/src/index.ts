import { Bot, type Context, type Universal } from '@satorijs/core'

export class IMBot extends Bot<Universal.User> {
  static inject = ['satori']

  constructor(ctx: Context, user: Universal.User) {
    super(ctx, user, 'im')
    this.user = user
  }

  async connect() {
    this.online()
  }
}

export default IMBot
