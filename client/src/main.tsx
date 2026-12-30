import React from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from 'react-router-dom';
import { AuthProvider } from './shared/api/auth';
import { installWebBridge } from './shared/api/bridge';
import { ThemeProvider } from './shared/theme/ThemeProvider';
import { router } from './app/routes/router';
import './styles.css';

// Web 版入口：先装 Web 桥接 shim（复刻 window.yibiao 形状，底层走 shared/api + SSE），
// 再挂 Data Router（鉴权登录守卫 + 全局 Provider + 真实 App）。
// 桌面专属能力（update / GPU / license / agent）由 bridge 的 no-op stub 降级（见 bridge.ts）。
installWebBridge();

const queryClient = new QueryClient();

createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <RouterProvider router={router} />
        </AuthProvider>
      </QueryClientProvider>
    </ThemeProvider>
  </React.StrictMode>,
);
