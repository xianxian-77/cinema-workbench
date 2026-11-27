import {useEffect, useRef, useState} from 'react';
import type {WechatLoginResult} from '../../shared/production-types';
import {monitorWechatLogin, wechatLoginError} from './wechat-login';
import {Button, type Action} from './shared';

import {call as request} from '../app/production-client';

export function WechatConnection({connected: initialConnected, call = request}: {connected: boolean; call?: Action}) {
  const [connected, setConnected] = useState(initialConnected);
  const [expanded, setExpanded] = useState(false);
  const [session, setSession] = useState<WechatLoginResult | null>(null);
  const [phase, setPhase] = useState<'idle' | 'loading' | 'waiting' | 'finished' | 'error'>('idle');
  const [detail, setDetail] = useState('');
  const [retry, setRetry] = useState(0);
  const revision = useRef(0);
  const polling = phase === 'waiting';
  useEffect(() => {setConnected(initialConnected);}, [initialConnected]);
  useEffect(() => () => {revision.current++;}, []);
  useEffect(() => {
    if (!expanded) return;
    let live = true;
    const current = revision.current;
    void call('wechat.status').then(result => {
      if (live && current === revision.current && result) setConnected(result.connected);
    }).catch(() => {});
    return () => {live = false;};
  }, [expanded, call]);
  useEffect(() => {
    if (!session) return;
    return () => {void call('wechat.cancelLogin', {qrCode: session.qrCode}).catch(() => {});};
  }, [session?.qrCode, call]);
  useEffect(() => {
    if (!session || !polling || !expanded) return;
    const monitor = monitorWechatLogin({
      active: () => !document.hidden,
      check: () => call('wechat.checkLogin', {qrCode: session.qrCode}),
      onUpdate: result => {
        setDetail(result.detail);
        if (result.connected) {setConnected(true); setSession(null); setPhase('finished');}
        else if (['expired', 'blocked', 'cancelled'].includes(result.status || '')) setPhase('finished');
      },
      onError: message => {setDetail(wechatLoginError(message)); setPhase('error');},
    });
    const resume = () => {if (!document.hidden) monitor.resume();};
    document.addEventListener('visibilitychange', resume);
    return () => {monitor.stop(); document.removeEventListener('visibilitychange', resume);};
  }, [session?.qrCode, polling, expanded, retry, call]);
  const login = async () => {
    const current = ++revision.current;
    setSession(null); setPhase('loading'); setDetail('正在获取二维码…');
    try {
      const result = await call('wechat.login');
      if (current !== revision.current) {
        if (result) void call('wechat.cancelLogin', {qrCode: result.qrCode}).catch(() => {});
        return;
      }
      if (!result?.imageDataUrl?.startsWith('data:image/png;base64,')) throw new Error('未能生成二维码，请重新获取。');
      setSession(result); setPhase('waiting'); setDetail('用微信扫一扫，并在手机上确认。');
    } catch (error) {
      if (current === revision.current) {setPhase('error'); setDetail(wechatLoginError(error instanceof Error ? error.message : ''));}
    }
  };
  return <details className="production-service-settings" open={expanded} onToggle={event => setExpanded(event.currentTarget.open)}>
    <summary><span>个人微信</span><small>{connected ? '已连接' : '未连接'}</small></summary>
    <div className="production-service-fields wechat-connection">
      {session && <div className={`wechat-qr ${phase === 'finished' ? 'wechat-qr-expired' : ''}`}><img src={session.imageDataUrl} width={256} height={256} alt="微信连接二维码"/></div>}
      {detail && <p className="wechat-status" role={phase === 'error' ? 'alert' : 'status'}>{detail}</p>}
      <div className="button-row">
        <Button disabled={phase === 'loading'} onClick={() => void login()}>{session ? '刷新二维码' : phase === 'loading' ? '正在获取…' : connected ? '重新绑定' : '连接微信'}</Button>
        {session && phase === 'error' && <Button onClick={() => {setPhase('waiting'); setRetry(value => value + 1);}}>重新检查</Button>}
        {(session || phase === 'loading') && <Button onClick={() => {revision.current++; setSession(null); setPhase('idle'); setDetail('');}}>取消</Button>}
      </div>
    </div>
  </details>;
}
