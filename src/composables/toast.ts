import { ElMessage } from 'element-plus/es/components/message/index';
import 'element-plus/es/components/message/style/css';

export function showSuccess(message: string) {
  if (!message) return;
  ElMessage({
    message,
    type: 'success',
    grouping: true,
    duration: 2200,
    customClass: 'pdf-toast',
  });
}

export function showInfo(message: string) {
  if (!message) return;
  ElMessage({
    message,
    type: 'info',
    grouping: true,
    showClose: true,
    duration: 3500,
    customClass: 'pdf-toast',
  });
}

export function showWarning(message: string) {
  if (!message) return;
  ElMessage({
    message,
    type: 'warning',
    grouping: true,
    showClose: true,
    duration: 3500,
    customClass: 'pdf-toast',
  });
}

export function showError(message: string) {
  if (!message) return;
  ElMessage({
    message,
    type: 'error',
    grouping: true,
    showClose: true,
    duration: 4500,
    customClass: 'pdf-toast',
  });
}
