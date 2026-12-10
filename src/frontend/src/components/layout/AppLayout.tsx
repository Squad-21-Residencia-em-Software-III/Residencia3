import { useEffect, useId, useRef, useState } from 'react';
import type { ComponentType, ReactNode } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { cva } from 'class-variance-authority';
import { UserRound } from 'lucide-react';
import {
  Avatar,
  ChevronLeftIcon,
  CloseIcon,
  LogoutIcon,
  MenuIcon,
  PlusIcon,
  SettingsIcon,
} from '../ui';
import { ModalPreferenciasPwa } from '../pwa/ModalPreferenciasPwa';
import { SinoNotificacoes } from './SinoNotificacoes';
import type { NotificacaoItem } from './SinoNotificacoes';
import { cn } from '../../utils/cn';
import { ID_CONTEUDO, SaltoConteudo } from '../acessibilidade/SaltoConteudo';
import { useDialogoAcessivel } from '../../hooks/useDialogoAcessivel';
import { useMediaQuery } from '../../hooks/useMediaQuery';
import { useAuthOpcional } from '../../contexts/AuthContext';
import { nomeClasseDoUsuario } from '../../types/usuario';

export type NavItem = {
  path: string;
  label: string;
  icon: ComponentType<{ size?: number }>;
  section?: string;
  badge?: number | string;
  badgeTone?: 'warning' | 'danger' | 'info' | 'neutral';
};

type AppLayoutProps = {
  navItems: NavItem[];
  title: string;
  actionLabel?: string;
  onAction?: () => void;
  user?: { name: string; role: string };
  onLogout?: () => void;
  /** Notificações reais (SCRUM-223); sem fonte ainda, o sino mostra o estado vazio. */
  notificacoes?: NotificacaoItem[];
  children: ReactNode;
};

const sidebarBadgeVariants = cva(
  'ml-1.5 rounded-full px-1.5 py-0.5 text-xs leading-tight font-bold',
  {
    variants: {
      tone: {
        warning: 'border border-amber-500/40 bg-amber-500/20 text-amber-300',
        danger: 'border border-red-500/40 bg-red-500/20 text-red-300',
        info: 'border border-blue-500/40 bg-blue-500/20 text-blue-300',
        neutral: 'bg-white/10 text-slate-200',
      },
    },
    defaultVariants: {
      tone: 'neutral',
    },
  }
);

export function AppLayout({
  navItems,
  title,
  actionLabel,
  onAction,
  onLogout,
  notificacoes,
  children,
}: AppLayoutProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [preferenciasOpen, setPreferenciasOpen] = useState(false);
  const [menuUsuarioAberto, setMenuUsuarioAberto] = useState(false);
  const menuUsuarioRef = useRef<HTMLDivElement>(null);
  const location = useLocation();
  const menu = useRef<HTMLElement>(null);
  const idMenu = useId();
  // Mesmo ponto de quebra do md do Tailwind (em media query, rem segue o tamanho padrão do navegador)
  const telaLarga = useMediaQuery('(min-width: 48rem)', true);
  const menuSobreposto = !telaLarga && mobileOpen;
  // No celular, o menu aberto se comporta como diálogo: foco dentro, o resto da página inerte, Escape fecha e o
  // foco volta ao botão
  useDialogoAcessivel({ aberto: menuSobreposto, dialogo: menu, aoFechar: () => setMobileOpen(false) });

  useEffect(() => {
    if (!menuUsuarioAberto) return;
    const aoClicarFora = (e: MouseEvent) => {
      if (menuUsuarioRef.current && !menuUsuarioRef.current.contains(e.target as Node)) {
        setMenuUsuarioAberto(false);
      }
    };
    const aoTeclar = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuUsuarioAberto(false);
    };
    document.addEventListener('mousedown', aoClicarFora);
    document.addEventListener('keydown', aoTeclar);
    return () => {
      document.removeEventListener('mousedown', aoClicarFora);
      document.removeEventListener('keydown', aoTeclar);
    };
  }, [menuUsuarioAberto]);

  const isHomePage = location.pathname === '/' || location.pathname === '/inicio';
  const isCompact = collapsed && !mobileOpen;
  const auth = useAuthOpcional();
  const usuarioAtual = auth?.usuario;

  const handleNavClick = () => {
    setMobileOpen(false);
  };

  const handleLogout = () => {
    setMobileOpen(false);
    onLogout?.();
  };

  return (
    <div className="flex h-full w-full overflow-hidden bg-page-bg">
      <SaltoConteudo />
      {/* Backdrop para fechar o menu ao clicar fora no mobile */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-95 bg-navy-900/55 backdrop-blur-xs md:hidden"
          onClick={() => setMobileOpen(false)}
          aria-hidden="true"
          data-fundo-dialogo
        />
      )}

      <aside
        ref={menu}
        id={idMenu}
        role={menuSobreposto ? 'dialog' : undefined}
        aria-modal={menuSobreposto ? true : undefined}
        aria-label={menuSobreposto ? 'Menu de navegação' : undefined}
        tabIndex={menuSobreposto ? -1 : undefined}
        // Fechado no celular, fica fora da tela: também fora do Tab e dos leitores de tela
        inert={!telaLarga && !mobileOpen ? true : undefined}
        className={cn(
          'fixed inset-y-0 left-0 z-100 flex h-full w-[270px] max-w-[82vw] shrink-0 flex-col border-r border-white/6 bg-sidebar shadow-2xl transition-all duration-250 ease-out md:relative md:z-auto md:max-w-none md:translate-x-0 md:shadow-none',
          mobileOpen ? 'translate-x-0' : '-translate-x-full md:translate-x-0',
          collapsed ? 'md:w-[68px]' : 'md:w-[236px]'
        )}
      >
        {/* Área da Logo: 72.5px fixos para que a borda inferior fique cravada em y=72px (meio do círculo toggle) */}
        <div className="flex h-[72.5px] min-h-[72.5px] shrink-0 items-center justify-center overflow-hidden border-b border-white/8 px-3">
          <img
            src={isCompact ? '/assets/FSPH_PIN.png' : '/assets/logo.png'}
            alt="FSPH — Fundação de Saúde Parreiras Horta"
            className={cn(
              'object-contain',
              isCompact ? 'h-9 w-9' : 'h-12 min-w-0 flex-1'
            )}
          />
          {/* Botão de fechar visível apenas no mobile */}
          <button
            type="button"
            className="ml-2 flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-white/8 text-white transition-colors hover:bg-white/16 md:hidden"
            onClick={() => setMobileOpen(false)}
            aria-label="Fechar menu"
            data-fechar-dialogo
          >
            <CloseIcon size={18} />
          </button>
        </div>

        {/* Botão Circular de Recolher: topo colado na base da Topbar (60px) e centro em 72px. Só na tela larga:
            escondido por CSS, ainda receberia o foco do menu no celular */}
        {telaLarga && (
        <button
          type="button"
          className="absolute top-[60px] -right-3 z-10 hidden h-6 w-6 cursor-pointer items-center justify-center rounded-full border border-border-strong bg-surface p-0 leading-none text-text shadow-md md:flex"
          onClick={() => setCollapsed((c) => !c)}
          aria-label={collapsed ? 'Expandir menu' : 'Recolher menu'}
          aria-expanded={!collapsed}
        >
          <span
            className={cn(
              'block shrink-0 transition-transform duration-300',
              collapsed && 'rotate-180'
            )}
          >
            <ChevronLeftIcon size={12} />
          </span>
        </button>
        )}

        <nav
          className={cn(
            'flex min-h-0 flex-1 flex-col gap-1 overflow-x-hidden overflow-y-auto px-2.5 pt-2.5',
            isCompact && 'md:pt-4'
          )}
          aria-label="Navegação principal"
        >
          {navItems.reduce<ReactNode[]>((acc, item, index) => {
            const prevSection = index > 0 ? navItems[index - 1].section : null;
            const isNewSection = item.section && item.section !== prevSection;

            if (isNewSection && !isCompact) {
              acc.push(
                <div
                  key={`section-${item.section}`}
                  className="px-3.5 pt-4 pb-1.5 font-display text-xs font-bold tracking-wider text-slate-400/55 uppercase"
                >
                  {item.section}
                </div>
              );
            } else if (isNewSection && isCompact) {
              acc.push(
                <div
                  key={`section-divider-${item.section}`}
                  className="mx-3 my-2.5 h-px bg-white/6"
                />
              );
            }

            const { path, label, icon: Icon, badge, badgeTone } = item;

            acc.push(
              <NavLink
                key={path}
                to={path}
                onClick={handleNavClick}
                className={({ isActive }) =>
                  cn(
                    'group relative flex w-full items-center gap-3 overflow-hidden rounded-md border px-3 py-2 text-left text-sm font-semibold tracking-tight whitespace-nowrap no-underline transition-all duration-150',
                    isActive
                      ? 'border-white/90 bg-white font-bold text-navy-900 shadow-md hover:bg-white hover:text-navy-900'
                      : 'border-transparent bg-transparent text-slate-400 hover:bg-white/6 hover:text-white',
                    isCompact && 'md:justify-center md:gap-0 md:px-0'
                  )
                }
                title={isCompact ? label : undefined}
                // Recolhido, só o ícone aparece: o nome (e o contador) continua para leitores de tela
                aria-label={isCompact ? (badge !== undefined ? `${label}, ${badge}` : label) : undefined}
              >
                {({ isActive }) => (
                  <>
                    <div
                      className={cn(
                        'flex shrink-0 items-center justify-center',
                        isActive ? 'text-action-primary' : 'text-current'
                      )}
                    >
                      <Icon size={18} />
                    </div>
                    {!isCompact && (
                      <div className="flex min-w-0 flex-1 items-center justify-between">
                        <span
                          className={cn(
                            'truncate',
                            isActive && 'text-navy-900'
                          )}
                        >
                          {label}
                        </span>
                        {badge !== undefined && (
                          <span
                            className={sidebarBadgeVariants({
                              tone: badgeTone ?? 'neutral',
                            })}
                          >
                            {badge}
                          </span>
                        )}
                      </div>
                    )}
                  </>
                )}
              </NavLink>
            );

            return acc;
          }, [])}
        </nav>
      </aside>

      <div className="flex h-full min-w-0 flex-1 flex-col">
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-border bg-surface px-3.5 shadow-2xs md:h-[60px] md:px-8">
          <div className="flex min-w-0 items-center gap-3">
            {/* Botão de Menu Hambúrguer Clássico (3 barras) no mobile */}
            <button
              type="button"
              className="-ml-1 inline-flex h-9 w-9 cursor-pointer items-center justify-center rounded-md border border-border bg-surface p-0 text-text transition-all hover:border-border-strong hover:bg-surface-hover active:scale-95 md:hidden"
              onClick={() => setMobileOpen(true)}
              aria-label="Abrir menu de navegação"
              aria-expanded={mobileOpen}
              aria-controls={idMenu}
              title="Abrir menu"
            >
              <MenuIcon size={20} />
            </button>

            <h1 className="m-0 truncate font-display text-sm font-bold text-text md:text-base">
              {title}
            </h1>
          </div>

          <div className="flex shrink-0 items-center gap-2 md:gap-3">
            {actionLabel && (
              <button
                type="button"
                className="inline-flex cursor-pointer items-center justify-center gap-2 rounded-lg bg-action-primary px-4 py-2 text-xs font-semibold text-on-action transition-colors hover:bg-action-primary-hover"
                onClick={onAction}
              >
                <PlusIcon />
                <span className="hidden md:inline">{actionLabel}</span>
              </button>
            )}
            {isHomePage && (
              <NavLink
                to="/sobre"
                className={({ isActive }) =>
                  cn(
                    'inline-flex h-7.5 cursor-pointer items-center justify-center rounded-md border border-primary bg-action-primary px-2.5 text-xs font-semibold whitespace-nowrap text-on-action no-underline transition-all hover:border-primary-hover hover:bg-action-primary-hover hover:shadow-sm md:h-8.5 md:px-3.5',
                    isActive && 'bg-action-primary-hover shadow-inner'
                  )
                }
              >
                Sobre Nós
              </NavLink>
            )}
            <SinoNotificacoes notificacoes={notificacoes} />
            <div ref={menuUsuarioRef} className="relative">
              <button
                type="button"
                className="flex h-9 w-9 cursor-pointer items-center justify-center overflow-hidden rounded-full border border-border bg-surface text-text-muted transition-all hover:border-border-strong hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                aria-label="Menu do usuário e preferências"
                aria-haspopup="menu"
                aria-expanded={menuUsuarioAberto}
                title={
                  usuarioAtual
                    ? `${usuarioAtual.nome} · ${nomeClasseDoUsuario(usuarioAtual)}`
                    : 'Menu do usuário e preferências'
                }
                onClick={() => setMenuUsuarioAberto((aberto) => !aberto)}
              >
                <UserRound size={16} strokeWidth={1.75} aria-hidden="true" />
              </button>

              {menuUsuarioAberto && (
                <div
                  role="menu"
                  aria-label="Menu do usuário"
                  className="absolute right-0 z-50 mt-2 w-64 overflow-hidden rounded-xl border border-border bg-surface shadow-lg"
                >
                  {usuarioAtual && (
                    <div className="border-b border-divider px-4 py-3">
                      <div className="truncate text-sm font-semibold text-text">
                        {usuarioAtual.nome}
                      </div>
                      <div className="truncate text-xs text-text-muted">
                        {nomeClasseDoUsuario(usuarioAtual)}
                      </div>
                    </div>
                  )}
                  <div className="p-1.5">
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuUsuarioAberto(false);
                        setPreferenciasOpen(true);
                      }}
                      className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-text-strong transition-colors hover:bg-surface-hover"
                    >
                      <SettingsIcon />
                      <span>Preferências do Aplicativo</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuUsuarioAberto(false);
                        handleLogout();
                      }}
                      className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-left text-xs font-medium text-danger transition-colors hover:bg-danger-bg"
                    >
                      <LogoutIcon size={16} />
                      <span>Sair da conta</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </header>
        <main id={ID_CONTEUDO} tabIndex={-1} className="min-w-0 flex-1 overflow-y-auto px-3 py-4 outline-none md:px-6 md:py-6">
          <div key={location.pathname} className="motion-safe:animate-tab-fade">
            {children}
          </div>
        </main>
      </div>
      <ModalPreferenciasPwa
        isOpen={preferenciasOpen}
        onClose={() => setPreferenciasOpen(false)}
      />
    </div>
  );
}
