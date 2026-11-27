import { useEffect, useState, type ReactNode } from "react";
import { Film } from "lucide-react";
import type { ProductionProjectSummary } from "../../shared/production-types";
import {useNearViewport} from '../app/use-near-viewport';

export function ProjectCover({ project, storyboard = false, fallback }: { project: Pick<ProductionProjectSummary, 'id' | 'coverPaths' | 'storyboardPaths'>; storyboard?: boolean; fallback?: ReactNode }) {
  const paths = storyboard ? [...new Set(project.storyboardPaths || [])].slice(0, 1) : project.coverPaths;
  const coverKey=`${project.id}:${paths.join('|')}`;
  const [loaded, setLoaded] = useState<{key:string;urls:string[]}>({key:'',urls:[]});
  const urls=loaded.key===coverKey?loaded.urls:[];
  const [lazyRef,nearViewport]=useNearViewport<HTMLDivElement>(coverKey);

  useEffect(() => {
    let live = true;
    setLoaded({key:coverKey,urls:[]});
    if(!nearViewport)return()=>{live=false;};
    Promise.all(
      paths.map((path) =>
        window.studio
          .call("production.asset", { projectId: project.id, path })
          .catch(() => ""),
      ),
    ).then((next) => {
      if (live) setLoaded({key:coverKey,urls:next.filter(Boolean)});
    });
    return () => {
      live = false;
    };
  }, [coverKey, nearViewport]);

  if (!urls.length)
    return (
      <div ref={lazyRef} className={`production-project-cover empty ${storyboard ? 'storyboard-cover' : ''}`}>
        {fallback || <><Film size={25}/><span>等待首张素材图</span></>}
      </div>
    );

  return (
    <div
      className={`production-project-cover count-${storyboard ? 1 : Math.min(urls.length, 3)} ${storyboard ? 'storyboard-cover' : ''}`}
    >
      {urls.slice(0, storyboard ? 1 : 3).map((url, index) => (
        <img
          key={`${url}-${index}`}
          src={url}
          alt=""
          loading="lazy"
          onError={() => setLoaded(current=>current.key===coverKey?{...current,urls:current.urls.filter(item=>item!==url)}:current)}
        />
      ))}
    </div>
  );
}
