// Generic typed-post UI; presentation hints never replace server authorization.
import { useEffect, useRef, useState } from 'react';
import type { ModuleDescriptor } from '../../../server/runtime.ts';
import type { Post, PostVersion, PostInput } from '../../../core/posts/post.service.ts';
import { useAuth } from '../auth/context.tsx';
import { api, message } from '../api/client.ts';
import { ErrorNotice, Empty } from './common.tsx';
function FileLink({ post, version }: {
    post: Post;
    version?: string;
}) {
    const [url, setUrl] = useState(''), [error, setError] = useState('');
    return <span><button type="button" onClick={async () => {
            try {
                setUrl((await api<{
                    url: string;
                }>('/api/posts/' + encodeURIComponent(post.uid) + (version ? '/versions/' + version : '') + '/download')).url);
                setError('');
            }
            catch (e) {
                setError(message(e));
            }
        }}>Get download link</button>{url && <a href={url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">Download (60 seconds)</a>}<ErrorNotice text={error}/></span>;
}
function Picture({ post }: {
    post: Post;
}) {
    const [url, setUrl] = useState('');
    useEffect(() => {
        let live = true;
        api<{
            url: string;
        }>('/api/posts/' + encodeURIComponent(post.uid) + '/download').then(v => {
            if (live)
                setUrl(v.url);
        }).catch(() => { });
        return () => { live = false; };
    }, [post.uid, post.revision]);
    return url ? <img className="post-image" src={url} alt="Post image" referrerPolicy="no-referrer"/> : null;
}
export function ContentModule({ module }: {
    module: ModuleDescriptor;
}) {
    const { actor } = useAuth(), [posts, setPosts] = useState<Post[]>([]), [total, setTotal] = useState(0), [offset, setOffset] = useState(0), [trash, setTrash] = useState(false), [error, setError] = useState(''), [editing, setEditing] = useState<Post | null>(null), [editor, setEditor] = useState(false), [type, setType] = useState<PostInput['dataType']>('string'), [value, setValue] = useState(''), [file, setFile] = useState<File | null>(null), [visibility, setVisibility] = useState<PostInput['visibility']>('owner'), [busy, setBusy] = useState(false), [history, setHistory] = useState<{
        post: Post;
        versions: PostVersion[];
    } | null>(null);
    const can = (post: Post, action: string) => !!actor && module.actions.includes(action) && (actor.role === 'IT' || actor.role === 'admin' || actor.role === 'member' && post.creatorUid === actor.uid);
    const loadSequence = useRef(0);
    const load = async (): Promise<void> => {
        const sequence = ++loadSequence.current;
        try {
            const data = await api<{
                posts: Post[];
                total: number;
            }>('/api/modules/' + module.id + '/posts?limit=20&offset=' + offset + (trash ? '&includeDeleted=true' : ''));
            if (sequence !== loadSequence.current) return;
            setPosts(data.posts);
            setTotal(data.total);
            setError('');
        }
        catch (e) {
            if (sequence === loadSequence.current) setError(message(e));
        }
    };
    useEffect(() => { void load(); return () => { loadSequence.current++; }; }, [module.id, offset, trash, actor?.uid]);
    const open = (post: Post | null) => { setEditing(post); setEditor(true); setType(post?.dataType ?? (module.dataTypes.includes('string') ? 'string' : module.dataTypes[0])); setValue(post?.data == null ? '' : String(post.data)); setVisibility(post?.visibility ?? 'owner'); setFile(null); setError(''); };
    async function mutate(path: string, method: string, data: unknown) {
        try {
            await api(path, method, data);
            setHistory(null);
            await load();
        }
        catch (e) {
            setError(message(e));
        }
    }
    return <section><div className="section-heading"><div><p className="eyebrow">Module / {module.id}</p><h1>{module.display?.label ?? module.name}</h1><p>{module.display?.description ?? 'Typed posts, scoped permissions and recoverable edits.'}</p></div>{actor && actor.role !== 'view-only' && module.actions.includes('create') && <button onClick={() => open(null)}>New post</button>}</div>
 <ErrorNotice text={error}/>{actor && module.actions.includes('update') && <label className="check"><input type="checkbox" checked={trash} onChange={e => { setTrash(e.target.checked); setOffset(0); }}/>Include deleted posts you can edit</label>}
 {editor && <form className="panel editor" onSubmit={async (e) => {
                e.preventDefault();
                setBusy(true);
                setError('');
                try {
                    const input: PostInput = { dataType: type, visibility };
                    if (type === 'integer')
                        input.data = Number(value);
                    else if (type === 'string')
                        input.data = value;
                    else {
                        if (!file)
                            throw Error('Choose a file to upload');
                        if (file.size > module.maximumBytes)
                            throw Error('File exceeds module byte limit');
                        const prepared = await api<{
                            id: string;
                            capability: {
                                url: string;
                                method: 'PUT';
                                headers: Record<string, string>;
                            };
                        }>('/api/uploads/prepare', 'POST', { module: module.id, input, ...(editing ? { targetUid: editing.uid, expectedRevision: editing.revision } : {}) });
                        const response = await fetch(prepared.capability.url, { method: prepared.capability.method, headers: { ...prepared.capability.headers, ...(file.type ? { 'content-type': file.type } : {}) }, body: file, referrerPolicy: 'no-referrer' });
                        if (!response.ok)
                            throw Error('Upload failed');
                        await api('/api/uploads/' + prepared.id + '/complete', 'POST', file.type ? { mime: file.type } : {});
                        await load();
                        setEditor(false);
                        return;
                    }
                    await api(editing ? '/api/posts/' + encodeURIComponent(editing.uid) : '/api/modules/' + module.id + '/posts', editing ? 'PATCH' : 'POST', editing ? { expectedRevision: editing.revision, input } : input);
                    await load();
                    setEditor(false);
                }
                catch (e) {
                    setError(message(e));
                }
                finally {
                    setBusy(false);
                }
            }}>
 <h2>{editing ? 'Edit post' : 'Create post'}</h2><label>Data type<select aria-label="Data type" value={type} onChange={e => { setType(e.target.value as PostInput['dataType']); setFile(null); }}>{module.dataTypes.map(t => <option key={t}>{t}</option>)}</select></label>
 {type === 'string' ? <label>Content<textarea aria-label="Content" required value={value} onChange={e => setValue(e.target.value)}/></label> : type === 'integer' ? <label>Value<input aria-label="Value" required type="number" step="1" value={value} onChange={e => setValue(e.target.value)}/></label> : <label>File<input required type="file" accept={type === 'image' ? '.jpg,.jpeg,.png,.gif,.webp' : type === 'pdf' ? '.pdf' : '.docx,.xlsx,.pptx'} onChange={e => setFile(e.target.files?.[0] ?? null)}/></label>}
 <label>Visibility<select aria-label="Visibility" value={visibility} onChange={e => setVisibility(e.target.value as PostInput['visibility'])}><option value="owner">Owner</option><option value="members">Members</option><option value="module">Module / public where enabled</option></select></label><div className="actions"><button disabled={busy}>{busy ? 'Saving…' : 'Save post'}</button><button type="button" className="secondary" onClick={() => setEditor(false)}>Cancel</button></div></form>}
 <div className="posts">{posts.map(post => <article className="panel post" key={post.uid}><div className="post-meta">{post.dataType} · {post.visibility} · revision {post.revision}{post.deletedAt ? ' · deleted' : ''}</div>{post.data !== null ? <p className="post-content">{String(post.data)}</p> : <><p>{post.mimeType}</p>{post.dataType === 'image' && !post.deletedAt && <Picture post={post}/>}<FileLink post={post}/></>}<details><summary>Identity and provenance</summary><dl><dt>UID</dt><dd>{post.uid}</dd><dt>Creator</dt><dd>{post.creatorUid}</dd><dt>Updated</dt><dd>{new Date(post.updatedAt).toLocaleString()}</dd></dl></details><div className="actions">
 {can(post, 'update') && !post.deletedAt && <button className="secondary" onClick={() => open(post)}>Edit</button>}{can(post, 'update') && <button className="secondary" onClick={async () => {
                    try {
                        setHistory({ post, versions: await api<PostVersion[]>('/api/posts/' + encodeURIComponent(post.uid) + '/versions') });
                    }
                    catch (e) {
                        setError(message(e));
                    }
                }}>History</button>}
 {post.deletedAt && can(post, 'update') ? <button onClick={() => mutate('/api/posts/' + encodeURIComponent(post.uid) + '/restore', 'POST', { expectedRevision: post.revision })}>Restore post</button> : can(post, 'delete') && <button className="danger" onClick={() => {
                    if (window.confirm('Soft delete this post? It stays recoverable until IT cleanup.'))
                        void mutate('/api/posts/' + encodeURIComponent(post.uid), 'DELETE', { expectedRevision: post.revision });
                }}>Soft delete</button>}</div></article>)}</div>
 {!posts.length && <Empty>No visible posts yet.</Empty>}<div className="actions"><button className="secondary" disabled={!offset} onClick={() => setOffset(Math.max(0, offset - 20))}>Previous</button><span>{total} authorized posts</span><button className="secondary" disabled={offset + 20 >= total} onClick={() => setOffset(offset + 20)}>Next</button></div>
 {history && <section className="panel" aria-label="Version history"><h2>Version history</h2><button className="secondary" onClick={() => setHistory(null)}>Close history</button>{history.versions.map(version => <article key={version.id}><h3>Version {version.id}</h3><p>{String(version.snapshot.data ?? version.snapshot.mimeType ?? 'File')}</p><p>{new Date(version.createdAt).toLocaleString()} · {version.actorUid}</p>{version.storageKey && <FileLink post={history.post} version={version.id}/>}<button onClick={() => mutate('/api/posts/' + encodeURIComponent(history.post.uid) + '/versions/' + version.id + '/restore', 'POST', { expectedRevision: history.post.revision })}>Restore version {version.id}</button></article>)}{!history.versions.length && <Empty>No earlier versions.</Empty>}</section>}
 </section>;
}
