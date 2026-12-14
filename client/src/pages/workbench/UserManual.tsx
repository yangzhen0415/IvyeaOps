/// <reference types="vite/client" />
import content from "../../../../docs/USAGE.md?raw";
import { MarkdownReport } from "../../lib/reportFormat";
export default function UserManual(){return <article style={{maxWidth:960,margin:"0 auto",padding:"24px 18px 64px",lineHeight:1.85,background:"var(--bg1)",borderRadius:16}}><MarkdownReport text={content}/></article>;}
