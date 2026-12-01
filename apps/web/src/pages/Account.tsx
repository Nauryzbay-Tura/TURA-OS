import { useState } from 'react';
import { api, dt, Me } from '../api';
import { useLoad } from '../hooks';
import { Badge, Card, ErrorBox, Icon, Loading, useUi } from '../ui/kit';
import { MfaSetup, PasswordForm } from './Auth';

export function Account({ me, reload }: { me: Me; reload: () => void }) {
  const { data: sessions, reload: rs, error } = useLoad(() => api.get('/auth/sessions'));
  const [setup, setSetup] = useState(false);
  const ui = useUi();
  return <>
    <div className="page-head"><div><h1>Безопасность</h1><p className="sub">{me.name}</p></div></div>
    <div className="grid g2">
      <Card title="Двухфакторная аутентификация">
        {me.mfaEnabled ? <div className="alert ok"><Icon n="shield" />MFA включена.</div> : setup ? <MfaSetup onDone={() => { setSetup(false); reload(); }} /> :
          <><p className="small muted">Код из приложения на телефоне при каждом входе. Обязательна для руководящих ролей.</p><button className="primary" onClick={() => setSetup(true)}>Включить MFA</button></>}
      </Card>
      <Card title="Смена пароля"><PasswordForm onDone={() => { ui.toast('Пароль изменён', 'ok'); rs(); }} /></Card>
    </div>
    <Card title="Активные сессии" actions={<button className="sm" onClick={async () => { await api.post('/auth/sessions/revoke-others'); ui.toast('Другие сессии завершены', 'ok'); rs(); }}>Завершить все, кроме текущей</button>}>
      {error && <ErrorBox msg={error} />}{!sessions ? <Loading /> :
        <table><thead><tr><th>Устройство</th><th>IP</th><th>Вход</th><th>Активность</th><th></th></tr></thead><tbody>
          {sessions.map((s: any) => <tr key={s.id}><td className="small">{(s.userAgent ?? '—').slice(0, 60)} {s.current && <Badge kind="brand">текущая</Badge>}</td><td>{s.ip}</td><td>{dt(s.createdAt)}</td><td>{dt(s.lastSeenAt)}</td>
            <td>{!s.current && <button className="sm danger" onClick={async () => { await api.post(`/auth/sessions/${s.id}/revoke`); rs(); }}>Завершить</button>}</td></tr>)}</tbody></table>}
    </Card>
  </>;
}
