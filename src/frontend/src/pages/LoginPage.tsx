import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Eye, EyeOff } from 'lucide-react';
import { recursoAtivo } from '../config/recursosBackend';
import { useAuth } from '../contexts/AuthContext';
import { useTemaResolvido } from '../contexts/TemaContext';
import { ApiError } from '../services/api/http';
import { cn } from '../utils/cn';
import { Alert, Button, Modal, ModalFooter } from '../components/ui';
import { BotaoAcessibilidade } from '../components/acessibilidade/BotaoAcessibilidade';

interface FloatingInputProps {
  id: string;
  label: string;
  type?: string;
  value: string;
  onChange: (value: string) => void;
  autoComplete?: string;
  autoFocus?: boolean;
  disabled?: boolean;
  suffix?: ReactNode;
  ehEscuro: boolean;
}

function FloatingInput({
  id,
  label,
  type = 'text',
  value,
  onChange,
  autoComplete,
  autoFocus,
  disabled,
  suffix,
  ehEscuro,
}: FloatingInputProps) {
  return (
    <div className="relative mb-5 w-full text-left">
      <input
        id={id}
        type={type}
        placeholder=" "
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete={autoComplete}
        autoFocus={autoFocus}
        disabled={disabled}
        className={cn(
          'peer w-full appearance-none rounded-[14px] border pt-6 pr-11 pb-2.5 pl-4 font-sans text-[0.9375rem] transition-all duration-250 outline-none disabled:cursor-not-allowed disabled:opacity-60',
          ehEscuro
            ? 'border-white/15 bg-black/40 text-white hover:border-[#314569]/45 focus:border-primary focus:bg-black/55 focus:shadow-[0_0_0_1px_#1554b8,0_0_16px_rgba(21,84,184,0.25)]'
            : 'border-control-border bg-surface-alt text-text hover:border-primary focus:border-primary focus:bg-surface focus:shadow-[0_0_0_1px_#1554b8,0_0_12px_rgba(21,84,184,0.14)]',
        )}
      />
      <label
        htmlFor={id}
        className={cn(
          'pointer-events-none absolute top-[18px] left-4 font-sans text-[0.9375rem] font-normal tracking-normal transition-all duration-200 ease-[cubic-bezier(0.2,0.8,0.2,1)] peer-focus:top-2 peer-focus:text-[0.6875rem] peer-focus:font-semibold peer-focus:tracking-[0.4px] peer-focus:text-primary peer-[:not(:placeholder-shown)]:top-2 peer-[:not(:placeholder-shown)]:text-[0.6875rem] peer-[:not(:placeholder-shown)]:font-semibold peer-[:not(:placeholder-shown)]:tracking-[0.4px] peer-[:not(:placeholder-shown)]:text-primary',
          ehEscuro ? 'text-[#9ca3af]' : 'text-text-muted',
        )}
      >
        {label}
      </label>
      {suffix && <div className="absolute inset-y-0 right-0 flex items-center pr-4">{suffix}</div>}
    </div>
  );
}

function MarcaLogin({ ehEscuro, compacto = false }: { ehEscuro: boolean; compacto?: boolean }) {
  if (ehEscuro) {
    return (
      <img
        src="/assets/logo.png"
        alt="FSPH — Fundação de Saúde Parreiras Horta em Movimento"
        className={compacto ? 'w-2/3 max-w-[210px] object-contain' : 'w-full max-w-[316px] object-contain'}
      />
    );
  }

  return (
    <div
      role="img"
      aria-label="FSPH — Fundação de Saúde Parreiras Horta em Movimento"
      className="inline-flex items-center gap-3.5 select-none"
    >
      <img
        src="/assets/FSPH_PIN.png"
        alt=""
        aria-hidden="true"
        className={compacto ? 'h-14 w-auto shrink-0 object-contain' : 'h-20 w-auto shrink-0 object-contain sm:h-24'}
      />
      <div className="flex flex-col text-left leading-none">
        <span
          className={cn(
            'font-display font-extrabold tracking-[0.04em] text-text',
            compacto ? 'text-[2rem]' : 'text-[2.75rem]',
          )}
        >
          FSPH
        </span>
        <span
          className={cn(
            'mt-1 font-display font-semibold tracking-[0.28em] text-primary uppercase',
            compacto ? 'text-[0.58rem]' : 'text-[0.72rem]',
          )}
        >
          Em Movimento
        </span>
      </div>
    </div>
  );
}

export default function LoginPage() {
  const { login } = useAuth();
  const ehEscuro = (useTemaResolvido() ?? 'escuro') === 'escuro';
  const navigate = useNavigate();
  const location = useLocation();
  const destino = (location.state as { de?: string } | null)?.de ?? '/inicio';

  const [email, setEmail] = useState('');
  const [senha, setSenha] = useState('');
  const [mostrarSenha, setMostrarSenha] = useState(false);
  const [erro, setErro] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [ajudaAberta, setAjudaAberta] = useState(false);

  const mousePos = useRef({ x: 50, y: 50 });
  const currentPos = useRef({ x: 50, y: 50 });
  const bgRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef<number>(0);

  useEffect(() => {
    function handleMouseMove(e: MouseEvent) {
      mousePos.current = {
        x: (e.clientX / window.innerWidth) * 100,
        y: (e.clientY / window.innerHeight) * 100,
      };
    }

    function animateGlow() {
      currentPos.current.x += (mousePos.current.x - currentPos.current.x) * 0.065;
      currentPos.current.y += (mousePos.current.y - currentPos.current.y) * 0.065;
      if (bgRef.current) {
        bgRef.current.style.setProperty('--mx', `${currentPos.current.x}%`);
        bgRef.current.style.setProperty('--my', `${currentPos.current.y}%`);
      }
      rafRef.current = requestAnimationFrame(animateGlow);
    }

    window.addEventListener('mousemove', handleMouseMove);
    rafRef.current = requestAnimationFrame(animateGlow);

    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      cancelAnimationFrame(rafRef.current);
    };
  }, []);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (enviando) return;
    setErro('');

    if (!email.trim() || !senha) {
      setErro('Informe seu e-mail e sua senha.');
      return;
    }

    setEnviando(true);
    try {
      await login(email.trim().toLowerCase(), senha);
      navigate(destino, { replace: true });
    } catch (err) {
      setErro(
        err instanceof ApiError
          ? err.mensagemCompleta
          : 'Não foi possível entrar. Tente novamente mais tarde.',
      );
      setEnviando(false);
    }
  }

  return (
    <div
      ref={bgRef}
      role="main"
      className={cn(
        'relative flex min-h-full w-full overflow-hidden font-sans [--mx:50%] [--my:50%]',
        ehEscuro ? 'login-escuro bg-[#0b1228]' : 'bg-page-bg',
      )}
    >
      {/* Preferências de aparência e acessibilidade antes do login (SCRUM-305) */}
      <BotaoAcessibilidade
        className="absolute top-4 right-4 z-20"
        superficie={ehEscuro ? 'escura' : 'clara'}
        mostrarTema
      />

      {/* Brilho interativo que acompanha o cursor */}
      <div
        className={cn(
          'pointer-events-none absolute inset-0 z-0',
          ehEscuro
            ? 'bg-[radial-gradient(600px_circle_at_var(--mx)_var(--my),rgba(21,84,184,0.22)_0%,rgba(21,84,184,0.06)_45%,transparent_70%)]'
            : 'bg-[radial-gradient(600px_circle_at_var(--mx)_var(--my),rgba(21,84,184,0.09)_0%,rgba(21,84,184,0.03)_45%,transparent_70%)]',
        )}
      />

      {/* Luz ambiente estática */}
      <div
        className={cn(
          'pointer-events-none absolute inset-0 z-0',
          ehEscuro
            ? 'bg-[radial-gradient(circle_at_15%_50%,rgba(21,84,184,0.05)_0%,transparent_50%),radial-gradient(circle_at_85%_30%,rgba(14,23,46,0.08)_0%,transparent_50%)]'
            : 'bg-[radial-gradient(circle_at_15%_50%,rgba(21,84,184,0.06)_0%,transparent_50%),radial-gradient(circle_at_85%_30%,rgba(14,23,46,0.04)_0%,transparent_50%)]',
        )}
      />

      {/* Container principal em 2 colunas simétricas */}
      <div className="relative z-10 mx-auto flex min-h-full w-full max-w-[1400px] flex-col items-center justify-center px-5 py-8 sm:px-10 lg:flex-row">
        {/* Coluna esquerda — Logo institucional na proporção áurea (316px = 268px visíveis vs 420px do card) */}
        <div className="hidden flex-1 animate-login-left flex-col items-center justify-center gap-8 p-8 lg:flex">
          <MarcaLogin ehEscuro={ehEscuro} />
        </div>

        {/* Coluna direita — Card glassmorphism */}
        <div className="flex w-full flex-1 animate-login-right items-center justify-center">
          <div
            data-login-card
            className={cn(
              'w-full max-w-[420px] rounded-[24px] border p-8 text-center sm:p-10',
              ehEscuro
                ? 'border-white/[0.07] bg-login-card shadow-login-card backdrop-blur-[30px] backdrop-saturate-120'
                : 'border-border bg-surface/95 shadow-[0_18px_45px_rgba(14,23,46,0.08)] backdrop-blur-[20px]',
            )}
          >
            {/* Logo compacta (mobile / tablet) */}
            <div className="mb-7 flex justify-center lg:hidden">
              <MarcaLogin ehEscuro={ehEscuro} compacto />
            </div>

            <h1
              className={cn(
                'mb-2 animate-login-cascade font-display text-[1.5rem] font-semibold tracking-[-0.5px] [animation-delay:300ms]',
                ehEscuro ? 'text-[#ebeeff]' : 'text-text',
              )}
            >
              Bem-Vindo De Volta
            </h1>
            <h2
              className={cn(
                'mb-9 animate-login-cascade font-sans text-[0.9375rem] font-medium tracking-[0.3px] [animation-delay:400ms]',
                ehEscuro ? 'text-[#9ca3af]' : 'text-text-muted',
              )}
            >
              Faça login para continuar
            </h2>

            <form onSubmit={handleSubmit} noValidate className="text-left">
              <div role="alert" aria-live="polite" className={erro ? 'mb-5' : undefined}>
                {erro && <Alert tone="danger">{erro}</Alert>}
              </div>

              <div className="animate-login-cascade [animation-delay:500ms]">
                <FloatingInput
                  id="login-email"
                  label="E-mail"
                  type="email"
                  autoComplete="username"
                  autoFocus
                  value={email}
                  onChange={setEmail}
                  disabled={enviando}
                  ehEscuro={ehEscuro}
                />
              </div>

              <div className="animate-login-cascade [animation-delay:600ms]">
                <FloatingInput
                  id="login-senha"
                  label="Senha"
                  type={mostrarSenha ? 'text' : 'password'}
                  autoComplete="current-password"
                  value={senha}
                  onChange={setSenha}
                  disabled={enviando}
                  ehEscuro={ehEscuro}
                  suffix={
                    <button
                      type="button"
                      onClick={() => setMostrarSenha((v) => !v)}
                      aria-label={mostrarSenha ? 'Ocultar senha' : 'Mostrar senha'}
                      aria-pressed={mostrarSenha}
                      // Alvo de toque de pelo menos 24 px (WCAG 2.5.8, SCRUM-306)
                      className={cn(
                        'flex size-8 cursor-pointer items-center justify-center rounded-md border-none bg-transparent transition-colors duration-200',
                        ehEscuro ? 'text-[#9ca3af] hover:text-white' : 'text-text-muted hover:text-text',
                      )}
                    >
                      {mostrarSenha ? (
                        <EyeOff size={20} strokeWidth={1.8} />
                      ) : (
                        <Eye size={20} strokeWidth={1.8} />
                      )}
                    </button>
                  }
                />
              </div>

              <div className="animate-login-cascade [animation-delay:750ms]">
                <button
                  type="submit"
                  disabled={enviando}
                  className={cn(
                    'relative mt-2.5 mb-6 w-full cursor-pointer rounded-[14px] border-none px-5 py-4 font-display text-[0.9375rem] font-semibold transition-all duration-250 hover:not-disabled:-translate-y-px active:not-disabled:translate-y-px disabled:cursor-not-allowed disabled:opacity-70',
                    ehEscuro
                      ? 'bg-[#1554b8] text-white hover:not-disabled:bg-[#1040a0]'
                      : 'bg-action-primary text-on-action hover:not-disabled:bg-action-primary-hover',
                  )}
                >
                  {enviando ? (
                    <span className="flex items-center justify-center gap-2">
                      <svg
                        className="h-[18px] w-[18px] animate-spin"
                        viewBox="0 0 24 24"
                        fill="none"
                        aria-hidden="true"
                      >
                        <circle
                          cx="12"
                          cy="12"
                          r="10"
                          stroke="rgba(255,255,255,0.3)"
                          strokeWidth="3"
                        />
                        <path
                          d="M12 2a10 10 0 0 1 10 10"
                          stroke="white"
                          strokeWidth="3"
                          strokeLinecap="round"
                        />
                      </svg>
                      Entrando…
                    </span>
                  ) : (
                    'Entrar'
                  )}
                </button>
              </div>

              <div className="animate-login-cascade text-center [animation-delay:850ms]">
                <button
                  type="button"
                  onClick={() => setAjudaAberta(true)}
                  className={cn(
                    'cursor-pointer border-none bg-transparent font-sans text-[0.8125rem] font-medium transition-colors duration-200',
                    ehEscuro ? 'text-[#9ca3af] hover:text-white' : 'text-text-muted hover:text-text',
                  )}
                >
                  Problemas para acessar a conta?
                </button>
              </div>
            </form>

            {(recursoAtivo('portalSvo') || recursoAtivo('acompanhamentoExterno')) && (
              <nav
                aria-label="Acesso público SVO"
                className={cn(
                  'mt-7 border-t pt-6 text-center',
                  ehEscuro ? 'border-white/10' : 'border-divider',
                )}
              >
                <p
                  className={cn(
                    'mb-3 font-sans text-xs font-semibold tracking-wide uppercase',
                    ehEscuro ? 'text-[#cbd5e1]' : 'text-text-secondary',
                  )}
                >
                  Atendimento público — SVO
                </p>
                <div className="flex flex-col gap-2.5">
                  {recursoAtivo('portalSvo') && (
                    <Link
                      to="/solicitar-svo"
                      className={cn(
                        'flex min-h-11 w-full items-center justify-center rounded-[12px] border px-4 py-2.5 font-sans text-sm font-semibold transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2',
                        ehEscuro
                          ? 'border-white/20 bg-white/10 text-white hover:bg-white/15 focus-visible:outline-white'
                          : 'border-control-border bg-surface-alt text-text hover:bg-surface-hover focus-visible:outline-primary',
                      )}
                    >
                      Solicitar coleta SVO
                    </Link>
                  )}
                  {recursoAtivo('acompanhamentoExterno') && (
                    <Link
                      to="/acompanhar"
                      className={cn(
                        'flex min-h-11 w-full items-center justify-center rounded-[12px] border px-4 py-2.5 font-sans text-sm font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2',
                        ehEscuro
                          ? 'border-white/15 bg-transparent text-[#e2e8f0] hover:border-white/30 hover:bg-white/5 hover:text-white focus-visible:outline-white'
                          : 'border-control-border bg-surface text-text-secondary hover:bg-surface-alt focus-visible:outline-primary',
                      )}
                    >
                      Acompanhar solicitação SVO
                    </Link>
                  )}
                </div>
              </nav>
            )}
          </div>
        </div>
      </div>

      <Modal isOpen={ajudaAberta} title="Aviso" maxWidth="25rem" onClose={() => setAjudaAberta(false)}>
        <p className="text-sm leading-relaxed text-text-secondary">
          Confira as informações de acesso e tente novamente com atenção. O acesso é criado e
          liberado pelo administrador do sistema; caso o erro persista ou você tenha esquecido
          sua senha, procure o administrador para redefini-la.
        </p>
        <ModalFooter>
          <Button type="button" onClick={() => setAjudaAberta(false)}>Entendi</Button>
        </ModalFooter>
      </Modal>
    </div>
  );
}
