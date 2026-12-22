// Element UI's babel-plugin-component only rewrites service imports in certain
// AST positions; importing them directly keeps them safe to pass around as values.
declare module 'element-ui/lib/message' {
  const Message: typeof import('element-ui')['Message']
  export default Message
}

declare module 'element-ui/lib/notification' {
  const Notification: typeof import('element-ui')['Notification']
  export default Notification
}
