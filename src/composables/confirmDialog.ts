import { ElMessageBox } from 'element-plus/es/components/message-box/index';
import 'element-plus/es/components/message-box/style/css';

let pending: Promise<boolean> | undefined;

/** Shared confirmation dialog. Closing or cancelling always preserves the current work. */
export function confirmDialog(message: string, title = '操作确认', confirmButtonText = '确定') {
  if (pending) return Promise.resolve(false);
  pending = ElMessageBox.confirm(message, title, {
    confirmButtonText,
    cancelButtonText: '取消',
    type: 'warning',
    closeOnClickModal: false,
    customClass: 'pdf-confirm-dialog',
    buttonSize: 'default',
  })
    .then(
      () => true,
      () => false,
    )
    .finally(() => {
      pending = undefined;
    });
  return pending;
}
