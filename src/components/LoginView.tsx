import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Mail,
  UserCheck
} from 'lucide-react';
import { toast } from 'sonner';
import {
  acceptInviteAndSetPassword,
  getInviteDetails,
  loginWithEmail
} from '@/services/authService';
import type { AuthUser } from '@shared/types';

interface LoginViewProps {
  onLogin: (user: AuthUser) => void;
  onBack?: () => void;
}

export const LoginView: React.FC<LoginViewProps> = ({ onLogin, onBack }) => {
  const [isInviteMode, setIsInviteMode] = useState(false);
  const [inviteLoading, setInviteLoading] = useState(false);
  const [inviteDetails, setInviteDetails] = useState<{
    email?: string;
    fullName?: string;
    role?: string;
    clientName?: string;
  } | null>(null);
  const [inviteError, setInviteError] = useState<string | null>(null);

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('invite') !== null || window.location.hash.includes('access_token')) {
      setIsInviteMode(true);
      setInviteLoading(true);
      getInviteDetails()
        .then((res) => {
          if (res.valid) {
            setInviteDetails(res);
            if (res.email) setEmail(res.email);
          } else {
            setInviteError(res.error || 'Invitation link is invalid or expired.');
          }
        })
        .catch((err: any) => setInviteError(err?.message || 'Failed to verify invitation'))
        .finally(() => setInviteLoading(false));
    }
  }, []);

  const handleSwitchToLogin = () => {
    setIsInviteMode(false);
    setInviteDetails(null);
    setInviteError(null);
    setPassword('');
    setConfirmPassword('');
    if (typeof window !== 'undefined') {
      try {
        const url = new URL(window.location.href);
        url.searchParams.delete('invite');
        window.history.replaceState({}, document.title, url.pathname + (url.search ? url.search : ''));
      } catch {}
    }
  };

  const handleSubmitLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    try {
      const user = await loginWithEmail(email, password);
      toast.success(`Welcome back, ${user.fullName}`);
      onLogin(user);
    } catch (err: any) {
      toast.error(err?.message || 'Login failed');
    } finally {
      setLoading(false);
    }
  };

  const handleSubmitInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    if (password.length < 8) {
      toast.error('Password must be at least 8 characters');
      return;
    }
    if (password !== confirmPassword) {
      toast.error('Passwords do not match');
      return;
    }
    setLoading(true);
    try {
      const user = await acceptInviteAndSetPassword(password);
      if (typeof window !== 'undefined') {
        try {
          const url = new URL(window.location.href);
          url.searchParams.delete('invite');
          window.history.replaceState({}, document.title, url.pathname + (url.search ? url.search : ''));
        } catch {}
      }
      toast.success('Account activated! Welcome to Souron Eye.');
      onLogin(user);
    } catch (err: any) {
      toast.error(err?.message || 'Could not activate account');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex flex-col justify-center py-12 px-4 sm:px-6 lg:px-8">
      <div className="sm:mx-auto sm:w-full sm:max-w-md space-y-6">
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-500 hover:text-amber-700 transition-colors cursor-pointer"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            Back to Souron Eye
          </button>
        )}

        <div className="bg-white rounded-2xl border border-amber-200/80 shadow-sm p-8">
          <div className="flex flex-col items-center text-center mb-6">
            <picture>
              <source srcSet="/logo.webp" type="image/webp" />
              <img src="/logo.png" alt="Souron Eye" className="h-14 w-auto object-contain mb-3" />
            </picture>
            <h1 className="text-xl font-bold text-slate-900">
              {isInviteMode ? 'Activate Your Workspace Access' : 'Client & Operator Sign In'}
            </h1>
            <p className="text-xs text-slate-500 mt-1">
              {isInviteMode
                ? 'Set a secure password for your private Souron Eye account.'
                : 'Private invite-only recruitment intelligence platform.'}
            </p>
          </div>

          {isInviteMode ? (
            inviteLoading ? (
              <div className="py-10 flex flex-col items-center gap-2 text-sm text-slate-500">
                <Loader2 className="w-6 h-6 animate-spin text-amber-600" />
                Verifying your invitation…
              </div>
            ) : inviteError ? (
              <div className="rounded-xl bg-red-50 border border-red-200 p-4 text-center space-y-3">
                <AlertCircle className="w-6 h-6 text-red-600 mx-auto" />
                <p className="text-sm text-red-800">{inviteError}</p>
                <button
                  type="button"
                  onClick={handleSwitchToLogin}
                  className="text-xs font-semibold text-amber-700 hover:underline cursor-pointer"
                >
                  Go to Standard Login
                </button>
              </div>
            ) : (
              <form onSubmit={handleSubmitInvite} className="space-y-4">
                {inviteDetails && (
                  <div className="rounded-xl bg-amber-50/80 border border-amber-200 p-3.5 text-xs space-y-1">
                    <div className="flex items-center gap-1.5 font-semibold text-amber-950">
                      <UserCheck className="w-4 h-4 text-amber-700" />
                      {inviteDetails.fullName || inviteDetails.email}
                    </div>
                    {inviteDetails.clientName && (
                      <div className="flex items-center gap-1.5 text-amber-800">
                        <Building2 className="w-3.5 h-3.5" />
                        Workspace: {inviteDetails.clientName} ({inviteDetails.role})
                      </div>
                    )}
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">New Password</label>
                  <div className="relative">
                    <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      placeholder="Minimum 8 characters"
                      className="w-full pl-9 pr-10 py-2.5 text-sm rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword(!showPassword)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                    >
                      {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1.5">Confirm Password</label>
                  <div className="relative">
                    <CheckCircle2 className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type={showConfirmPassword ? 'text' : 'password'}
                      required
                      minLength={8}
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      placeholder="Re-enter password"
                      className="w-full pl-9 pr-10 py-2.5 text-sm rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-500"
                    />
                    <button
                      type="button"
                      onClick={() => setShowConfirmPassword(!showConfirmPassword)}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                    >
                      {showConfirmPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-2.5 px-4 rounded-xl btn-amber-primary text-sm flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
                >
                  {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                  Activate Account &amp; Enter
                </button>

                <div className="text-center pt-1">
                  <button
                    type="button"
                    onClick={handleSwitchToLogin}
                    className="text-xs text-slate-500 hover:text-amber-700 cursor-pointer"
                  >
                    Already have an account? Sign in instead
                  </button>
                </div>
              </form>
            )
          ) : (
            <form onSubmit={handleSubmitLogin} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">Work Email</label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@agency.com"
                    className="w-full pl-9 pr-3 py-2.5 text-sm rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">Password</label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type={showPassword ? 'text' : 'password'}
                    required
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full pl-9 pr-10 py-2.5 text-sm rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-amber-500/30 focus:border-amber-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword(!showPassword)}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                  >
                    {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
              </div>

              <button
                type="submit"
                disabled={loading}
                className="w-full py-2.5 px-4 rounded-xl btn-amber-primary text-sm flex items-center justify-center gap-2 disabled:opacity-60 cursor-pointer"
              >
                {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <ArrowRight className="w-4 h-4" />}
                Sign In to Workspace
              </button>
            </form>
          )}
        </div>

        <div className="text-center text-[11px] text-slate-400">
          © {new Date().getFullYear()} Souron Eye. All rights reserved.
        </div>
      </div>
    </div>
  );
};
