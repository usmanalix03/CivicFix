import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  Heart,
  Flame,
  Flag,
  TrendingUp,
  MessageCircle,
  CheckCircle2,
  AlertTriangle,
  RotateCcw,
  Pencil,
  Trash2,
  Send,
  Clock,
  MapPin,
} from 'lucide-react';
import { apiClient } from '../lib/axios';
import { CategoryBadge, StatusBadge } from '../components/ui/Badge';
import Button from '../components/ui/Button';
import Card from '../components/ui/Card';
import Modal from '../components/ui/Modal';
import ImagePicker from '../components/ImagePicker';
import EvidenceCapture from '../components/EvidenceCapture';
import ProofGallery from '../components/ProofGallery';
import Turnstile from '../components/Turnstile';
import MapView from '../components/MapView';
import { Textarea } from '../components/ui/Field';
import { LoadingState, ErrorState } from '../components/ui/Feedback';
import { formatCount, formatDateTime, timeAgo } from '../lib/format';
import useGeolocation from '../lib/useGeolocation';

const ACTION_LABELS = {
  INITIAL_REPORT: 'Reported the issue',
  CONFIRM_FIXED: 'Confirmed the fix',
  FLAG_SPAM: 'Flagged as spam',
  STILL_EXISTS: 'Re-verified it still exists',
};

const ACTION_ICONS = {
  INITIAL_REPORT: Flame,
  CONFIRM_FIXED: CheckCircle2,
  FLAG_SPAM: Flag,
  STILL_EXISTS: RotateCcw,
};

function formatCountdown(contestedAt) {
  if (!contestedAt) return null;
  const deadline = new Date(contestedAt).getTime() + 48 * 3600 * 1000;
  const remaining = deadline - Date.now();
  if (remaining <= 0) return 'Appeal window closed (pending auto-archive)';
  const hours = Math.floor(remaining / 3600000);
  const mins = Math.floor((remaining % 3600000) / 60000);
  return `${hours}h ${mins}m left to appeal before auto-archive`;
}

export default function IssueDetail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { coords: liveCoords } = useGeolocation({ watch: true });

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [comment, setComment] = useState('');

  const [actionModal, setActionModal] = useState(null);
  const [actionFile, setActionFile] = useState(null);
  const [appealOpen, setAppealOpen] = useState(false);
  const [appealEvidence, setAppealEvidence] = useState({ files: [], location: null, source: null });
  const [appealTurnstileToken, setAppealTurnstileToken] = useState('');
  const [appealTurnstileReset, setAppealTurnstileReset] = useState(0);
  const [editOpen, setEditOpen] = useState(false);
  const [editDesc, setEditDesc] = useState('');
  const [deleteOpen, setDeleteOpen] = useState(false);

  const appealCoords = appealEvidence.location || liveCoords;
  const canTuneAppealLocation = appealEvidence.source === 'UPLOAD';

  const reload = useCallback(async () => {
    try {
      const params = liveCoords.lat != null ? { lat: liveCoords.lat, lng: liveCoords.lng } : undefined;
      const res = await apiClient.get(`/reports/${id}`, { params });
      setData(res.data);
      setError(null);
    } catch (e) {
      setError(e.response?.data?.error || 'Failed to load issue.');
    } finally {
      setLoading(false);
    }
  }, [id, liveCoords.lat, liveCoords.lng]);

  useEffect(() => {
    const timer = setTimeout(() => {
      reload();
    }, 0);
    return () => clearTimeout(timer);
  }, [reload]);

  const toggleLike = async () => {
    setBusy(true);
    try {
      const res = await apiClient.post(`/reports/${id}/like`);
      setData((d) => ({
        ...d,
        hasLiked: res.data.isLiked,
        likes_count: Math.max(0, (d.likes_count || 0) + (res.data.isLiked ? 1 : -1)),
      }));
    } catch {
      /* silent */
    } finally {
      setBusy(false);
    }
  };

  const addComment = async (e) => {
    e.preventDefault();
    if (!comment.trim()) return;
    setBusy(true);
    try {
      const res = await apiClient.post(`/reports/${id}/comment`, { content: comment });
      setData((d) => ({ ...d, comments: [...(d.comments || []), res.data.comment] }));
      setComment('');
    } catch {
      /* silent */
    } finally {
      setBusy(false);
    }
  };

  const submitAction = async (action) => {
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('action', action);
      if (liveCoords.lat != null) {
        fd.append('lat', String(liveCoords.lat));
        fd.append('lng', String(liveCoords.lng));
      }
      if (actionFile && action !== 'FLAG_SPAM') fd.append('image', actionFile);
      await apiClient.post(`/reports/${id}/action`, fd);
      setActionModal(null);
      setActionFile(null);
      reload();
    } catch (e) {
      setError(e.response?.data?.error || 'Action failed.');
    } finally {
      setBusy(false);
    }
  };

  const submitAppeal = async () => {
    if (
      appealEvidence.files.length < 2 ||
      !appealEvidence.source ||
      appealCoords.lat == null ||
      appealCoords.lng == null ||
      !appealTurnstileToken
    ) {
      return;
    }
    setBusy(true);
    try {
      const fd = new FormData();
      appealEvidence.files.forEach((file) => fd.append('images', file));
      fd.append('lat', String(appealCoords.lat));
      fd.append('lng', String(appealCoords.lng));
      fd.append('locationSource', appealEvidence.source);
      fd.append('turnstileToken', appealTurnstileToken);
      await apiClient.post(`/reports/${id}/appeal`, fd);
      setAppealOpen(false);
      setAppealEvidence({ files: [], location: null, source: null });
      reload();
    } catch (e) {
      setError(e.response?.data?.error || 'Appeal failed.');
      setAppealTurnstileReset((k) => k + 1);
    } finally {
      setBusy(false);
    }
  };

  const fineTuneAppealLocation = ({ lat, lng }) => {
    if (!canTuneAppealLocation) return;
    setAppealEvidence((current) => ({ ...current, location: { lat, lng } }));
  };

  const saveEdit = async () => {
    setBusy(true);
    try {
      await apiClient.put(`/reports/${id}`, { description: editDesc });
      setEditOpen(false);
      reload();
    } catch (e) {
      setError(e.response?.data?.error || 'Update failed.');
    } finally {
      setBusy(false);
    }
  };

  const removeIssue = async () => {
    setBusy(true);
    try {
      await apiClient.delete(`/reports/${id}`);
      navigate('/map', { replace: true });
    } catch (e) {
      setError(e.response?.data?.error || 'Delete failed.');
      setDeleteOpen(false);
    } finally {
      setBusy(false);
    }
  };

  if (loading) return <LoadingState label="Loading issue…" />;
  if (error && !data) return <ErrorState message={error} onRetry={reload} />;

  const p = data?.permissions || {};
  const open = ['ACTIVE', 'NEEDS_VERIFICATION', 'CONTESTED'].includes(data?.status);
  const verificationOpen = data?.status === 'NEEDS_VERIFICATION' && p.canVerify;
  const vp = data?.verificationProgress;
  const myActions = data?.myActions || [];
  const hasVotedConfirm = myActions.includes('CONFIRM_FIXED');
  const hasVotedOppose = myActions.includes('STILL_EXISTS');
  const hasFlaggedSpam = myActions.includes('FLAG_SPAM');
  const contestedCountdown = data?.status === 'CONTESTED' ? formatCountdown(data?.contested_at) : null;

  return (
    <div className="mx-auto max-w-5xl">
      <button
        onClick={() => navigate(-1)}
        className="mb-4 flex items-center gap-2 text-sm font-semibold text-gray-600 transition-colors hover:text-gray-900 dark:text-gray-400 dark:hover:text-white"
      >
        <ArrowLeft className="h-4 w-4" /> Back
      </button>

      {error && (
        <div className="mb-4 rounded-2xl bg-red-50 p-4 text-sm text-red-700 dark:bg-red-900/30 dark:text-red-400">
          {error}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        {/* Main column */}
        <div className="space-y-4 lg:col-span-2">
          <Card className="overflow-hidden">
            <ProofGallery primaryUrl={data?.imageUrl} proofImages={data?.proofImages} alt={data?.title} />
            <div className="p-5 sm:p-6">
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <CategoryBadge category={data?.category} />
                <StatusBadge status={data?.status} />
                {data?.ai_unverified && (
                  <span className="rounded-full bg-amber-50 px-2.5 py-0.5 text-xs font-semibold text-amber-700 ring-1 ring-amber-200 dark:bg-amber-500/10 dark:text-amber-300 dark:ring-amber-500/30">
                    Manual entry
                  </span>
                )}
              </div>
              <h1 className="text-xl font-extrabold tracking-tight text-gray-900 sm:text-2xl dark:text-white">
                {data?.title}
              </h1>
              {data?.description && (
                <p className="mt-3 whitespace-pre-wrap text-sm leading-relaxed text-gray-600 dark:text-gray-400">
                  {data.description}
                </p>
              )}

              <div className="mt-5 flex flex-wrap gap-2">
                <Metric icon={Flame} label="Reports" value={data?.density_score} tone="text-orange-500" />
                <Metric icon={Heart} label="Likes" value={data?.likes_count} tone="text-rose-500" />
                <Metric icon={Flag} label="Flags" value={data?.flag_count} tone="text-amber-500" />
                <Metric icon={TrendingUp} label="Escalations" value={data?.escalation_count} tone="text-purple-500" />
              </div>

              <div className="mt-4 flex flex-wrap gap-x-6 gap-y-1 text-xs text-gray-400 dark:text-gray-500">
                <span>Reported {timeAgo(data?.created_at)}</span>
                <span>Updated {timeAgo(data?.updated_at)}</span>
                {data?.contested_at && <span>Contested {formatDateTime(data.contested_at)}</span>}
                {data?.resolution_deadline && <span>Deadline {formatDateTime(data.resolution_deadline)}</span>}
              </div>
            </div>
          </Card>

          {/* Comments */}
          <Card className="p-5 sm:p-6">
            <h2 className="mb-4 flex items-center gap-2 text-sm font-bold text-gray-900 dark:text-white">
              <MessageCircle className="h-4 w-4 text-blue-500" /> Discussion
            </h2>

            {p.canComment && (
              <form onSubmit={addComment} className="mb-5 flex gap-2">
                <input
                  value={comment}
                  onChange={(e) => setComment(e.target.value)}
                  placeholder="Add a comment…"
                  className="flex-1 rounded-2xl border-0 bg-gray-100 px-4 py-3 text-sm text-gray-900 outline-none ring-1 ring-inset ring-transparent transition-all placeholder:text-gray-500 focus:bg-white focus:ring-2 focus:ring-blue-600 dark:bg-slate-700/50 dark:text-white dark:placeholder:text-gray-400 dark:focus:bg-slate-800 dark:focus:ring-blue-500"
                />
                <Button type="submit" icon={Send} disabled={!comment.trim()} loading={busy}>
                  Post
                </Button>
              </form>
            )}

            {!data?.comments?.length ? (
              <p className="py-4 text-center text-sm text-gray-400 dark:text-gray-500">No comments yet.</p>
            ) : (
              <div className="space-y-3">
                {data.comments.map((c) => (
                  <div key={c.id} className="rounded-2xl bg-gray-50 p-3 dark:bg-slate-800/60">
                    <p className="text-sm text-gray-700 dark:text-gray-200">{c.content}</p>
                    <p className="mt-1 text-[11px] text-gray-400 dark:text-gray-500">{timeAgo(c.created_at)}</p>
                  </div>
                ))}
              </div>
            )}
          </Card>

          {/* History */}
          <Card className="p-5 sm:p-6">
            <h2 className="mb-4 text-sm font-bold text-gray-900 dark:text-white">Activity timeline</h2>
            <div className="space-y-4">
              {data?.history?.map((h, i) => {
                const Icon = ACTION_ICONS[h.action_type] || Flame;
                const thumbs = Array.from(
                  new Set([...(Array.isArray(h.proof_images) ? h.proof_images : []), h.image_url].filter(Boolean)),
                );
                return (
                  <div key={i} className="flex items-start gap-3">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-gray-100 text-gray-500 dark:bg-slate-800 dark:text-gray-400">
                      <Icon className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-semibold text-gray-800 dark:text-gray-200">
                        {ACTION_LABELS[h.action_type] || h.action_type}
                      </p>
                      <p className="text-xs text-gray-400 dark:text-gray-500">{formatDateTime(h.created_at)}</p>
                      {thumbs.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-2">
                          {thumbs.map((url) => (
                            <img
                              key={url}
                              src={url}
                              alt=""
                              loading="lazy"
                              className="h-20 w-20 rounded-xl object-cover ring-1 ring-gray-200 dark:ring-slate-700"
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>
        </div>

        {/* Side column */}
        <div className="space-y-4">
          {data?.status === 'NEEDS_VERIFICATION' && vp && (
            <Card className="p-5">
              <h2 className="mb-2 text-sm font-bold text-gray-900 dark:text-white">Verification consensus</h2>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                Cycle #{vp.verificationCycle} · Quorum requires {vp.quorum} local citizen vote
                {vp.quorum === 1 ? '' : 's'} ({vp.eligibleCitizens} active in region).
              </p>
              <div className="mt-3 space-y-2 text-xs font-semibold">
                <div className="flex justify-between text-emerald-700 dark:text-emerald-300">
                  <span>Confirmed fixed</span>
                  <span>
                    {vp.confirmCount} / {vp.quorum}
                  </span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-gray-100 dark:bg-slate-800">
                  <div
                    className="h-full rounded-full bg-emerald-500 transition-all"
                    style={{ width: `${Math.min(100, (vp.confirmCount / vp.quorum) * 100)}%` }}
                  />
                </div>
                <div className="flex justify-between pt-1 text-amber-700 dark:text-amber-300">
                  <span>Still exists</span>
                  <span>
                    {vp.opposeCount} / {vp.quorum}
                  </span>
                </div>
                <div className="h-2 overflow-hidden rounded-full bg-gray-100 dark:bg-slate-800">
                  <div
                    className="h-full rounded-full bg-amber-500 transition-all"
                    style={{ width: `${Math.min(100, (vp.opposeCount / vp.quorum) * 100)}%` }}
                  />
                </div>
              </div>
              {data?.isNear === false && (
                <p className="mt-3 flex items-center gap-1.5 rounded-xl bg-amber-50 p-2.5 text-xs text-amber-800 dark:bg-amber-500/10 dark:text-amber-300">
                  <MapPin className="h-3.5 w-3.5 shrink-0" /> Move within 1 km of this issue to cast a verification vote.
                </p>
              )}
            </Card>
          )}

          {contestedCountdown && (
            <Card className="p-5">
              <h2 className="mb-1 flex items-center gap-2 text-sm font-bold text-amber-700 dark:text-amber-300">
                <Clock className="h-4 w-4" /> Reverse-consensus window
              </h2>
              <p className="text-xs text-gray-600 dark:text-gray-400">{contestedCountdown}</p>
            </Card>
          )}

          {open && (
            <Card className="p-5">
              <h2 className="mb-3 text-sm font-bold text-gray-900 dark:text-white">Take action</h2>

              <div className="space-y-2">
                {verificationOpen ? (
                  <>
                    <Button
                      full
                      variant="success"
                      icon={CheckCircle2}
                      disabled={hasVotedConfirm || liveCoords.lat == null || data?.isNear === false}
                      onClick={() => setActionModal('CONFIRM_FIXED')}
                    >
                      {hasVotedConfirm ? 'Already confirmed fixed' : "Confirm it's fixed"}
                    </Button>
                    <Button
                      full
                      variant="outline"
                      icon={RotateCcw}
                      disabled={hasVotedOppose || liveCoords.lat == null || data?.isNear === false}
                      onClick={() => setActionModal('STILL_EXISTS')}
                    >
                      {hasVotedOppose ? 'Already reported still exists' : 'Still exists'}
                    </Button>
                    {liveCoords.lat == null && (
                      <p className="text-xs text-gray-500 dark:text-gray-400">
                        Enable live GPS to verify on the ground.
                      </p>
                    )}
                  </>
                ) : (
                  !p.canAppeal && (
                    <>
                      <Button full variant="secondary" icon={Heart} onClick={toggleLike} loading={busy}>
                        {data?.hasLiked ? 'Unlike' : 'Like'} ({formatCount(data?.likes_count)})
                      </Button>
                      <Button
                        full
                        variant="ghost"
                        icon={Flag}
                        disabled={hasFlaggedSpam}
                        onClick={() => submitAction('FLAG_SPAM')}
                        loading={busy}
                      >
                        {hasFlaggedSpam ? 'Flagged as spam' : 'Flag as spam'}
                      </Button>
                    </>
                  )
                )}

                {p.canAppeal && (
                  <Button full icon={AlertTriangle} onClick={() => setAppealOpen(true)}>
                    Appeal with fresh photos
                  </Button>
                )}
              </div>
            </Card>
          )}

          {!open && (
            <Card className="p-5">
              <h2 className="mb-2 text-sm font-bold text-gray-900 dark:text-white">This issue is closed</h2>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                It was {data?.status?.toLowerCase()} by the community. No further actions can be taken.
              </p>
            </Card>
          )}

          {(p.canEdit || p.canDelete) && (
            <Card className="p-5">
              <h2 className="mb-3 text-sm font-bold text-gray-900 dark:text-white">Owner tools</h2>
              <div className="space-y-2">
                {p.canEdit && (
                  <Button
                    full
                    variant="outline"
                    icon={Pencil}
                    onClick={() => {
                      setEditDesc(data?.description || '');
                      setEditOpen(true);
                    }}
                  >
                    Edit details
                  </Button>
                )}
                {p.canDelete && (
                  <Button full variant="danger" icon={Trash2} onClick={() => setDeleteOpen(true)}>
                    Delete / withdraw
                  </Button>
                )}
              </div>
            </Card>
          )}
        </div>
      </div>

      {/* Action modal */}
      <Modal open={!!actionModal} onClose={() => setActionModal(null)} title="Confirm your action">
        {actionModal && (
          <div className="space-y-4">
            <p className="text-sm text-gray-600 dark:text-gray-400">
              {actionModal === 'CONFIRM_FIXED' &&
                'You’re confirming this issue is fixed on the ground. A locality-wide quorum must agree before it can close.'}
              {actionModal === 'STILL_EXISTS' &&
                'You’re re-verifying that this issue still exists. Attach a fresh photo as evidence.'}
              {actionModal === 'FLAG_SPAM' &&
                'You’re flagging this for authority review. It will not change the complaint status automatically.'}
            </p>
            {actionModal !== 'FLAG_SPAM' && <ImagePicker image={actionFile} onImage={setActionFile} compact />}
            <div className="flex gap-2">
              <Button variant="secondary" full onClick={() => setActionModal(null)}>
                Cancel
              </Button>
              <Button
                variant={actionModal === 'FLAG_SPAM' ? 'danger' : 'primary'}
                full
                loading={busy}
                onClick={() => submitAction(actionModal)}
              >
                Confirm
              </Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Appeal modal */}
      <Modal open={appealOpen} onClose={() => setAppealOpen(false)} title="Appeal with fresh photos">
        <div className="space-y-4">
          <p className="text-sm text-gray-600 dark:text-gray-400">
            An authority marked this issue as “not found”. Upload 2–3 fresh photos proving it still exists to return it
            to the active queue.
          </p>
          <EvidenceCapture
            value={appealEvidence.files}
            location={appealEvidence.location}
            liveLocation={liveCoords}
            source={appealEvidence.source}
            onChange={(next) =>
              setAppealEvidence((current) => ({
                files: next.files,
                location: next.location === undefined ? current.location : next.location,
                source: next.source === undefined ? current.source : next.source,
              }))
            }
            label="Fresh local evidence"
          />
          {appealEvidence.source && appealCoords.lat != null && (
            <div className="space-y-2">
              <MapView
                markers={[{ id: 'appeal-location', lat: appealCoords.lat, lng: appealCoords.lng, color: '#2563eb', size: 20 }]}
                center={[appealCoords.lat, appealCoords.lng]}
                zoom={16}
                followCenter
                onMapClick={canTuneAppealLocation ? fineTuneAppealLocation : undefined}
                className="h-48 w-full overflow-hidden rounded-2xl ring-1 ring-gray-100 dark:ring-white/10"
                scrollWheelZoom={false}
              />
              <p className="text-xs text-gray-500 dark:text-gray-400">
                {canTuneAppealLocation
                  ? 'Tap the map to fine-tune the evidence location.'
                  : 'Location is locked to the live camera capture.'}
              </p>
            </div>
          )}
          <Turnstile onToken={setAppealTurnstileToken} resetKey={appealTurnstileReset} />
          <div className="flex gap-2">
            <Button variant="secondary" full onClick={() => setAppealOpen(false)}>
              Cancel
            </Button>
            <Button
              full
              loading={busy}
              disabled={
                appealEvidence.files.length < 2 ||
                !appealEvidence.source ||
                appealCoords.lat == null ||
                appealCoords.lng == null ||
                !appealTurnstileToken
              }
              onClick={submitAppeal}
            >
              Submit appeal
            </Button>
          </div>
        </div>
      </Modal>

      {/* Edit modal */}
      <Modal open={editOpen} onClose={() => setEditOpen(false)} title="Edit issue">
        <div className="space-y-4">
          <Textarea
            id="edesc"
            label="Description"
            value={editDesc}
            onChange={(e) => setEditDesc(e.target.value)}
            maxLength={1000}
            rows={5}
          />
          <div className="flex gap-2">
            <Button variant="secondary" full onClick={() => setEditOpen(false)}>
              Cancel
            </Button>
            <Button full loading={busy} onClick={saveEdit}>
              Save changes
            </Button>
          </div>
        </div>
      </Modal>

      {/* Delete modal */}
      <Modal open={deleteOpen} onClose={() => setDeleteOpen(false)} title="Delete this report?">
        <div className="space-y-4">
          <p className="text-sm text-gray-600 dark:text-gray-400">
            If others have joined this issue, only your report is withdrawn and the pin stays for the community. If
            you’re the only reporter, it is removed entirely.
          </p>
          <div className="flex gap-2">
            <Button variant="secondary" full onClick={() => setDeleteOpen(false)}>
              Cancel
            </Button>
            <Button variant="danger" full loading={busy} onClick={removeIssue}>
              Yes, delete
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}

function Metric({ icon: Icon, label, value, tone }) {
  return (
    <div className="flex items-center gap-2 rounded-full bg-gray-100 px-3 py-1.5 dark:bg-slate-800">
      <Icon className={`h-4 w-4 ${tone}`} />
      <span className="text-xs font-semibold text-gray-500 dark:text-gray-400">{label}</span>
      <span className="text-sm font-bold text-gray-900 dark:text-white">{formatCount(value)}</span>
    </div>
  );
}
