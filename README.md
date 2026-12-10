# SyncSpace

![React](https://img.shields.io/badge/react-%2320232a.svg?style=for-the-badge&logo=react&logoColor=%2361DAFB)
![TailwindCSS](https://img.shields.io/badge/tailwindcss-%2338B2AC.svg?style=for-the-badge&logo=tailwind-css&logoColor=white)
![Supabase](https://img.shields.io/badge/Supabase-3ECF8E?style=for-the-badge&logo=supabase&logoColor=white)
![Vercel](https://img.shields.io/badge/vercel-%23000000.svg?style=for-the-badge&logo=vercel&logoColor=white)

An anonymous, real-time clipboard workspace. Drop text, links, files, or code snippets and see them sync instantly across all your devices without ever needing to log in or create an account.

## Live Demo
**Check out the live application here:** [https://syncspace1.vercel.app/](https://syncspace1.vercel.app/)

---

## Features

* **Real-Time Syncing:** Powered by Supabase WebSockets. Watch text and code update instantly across multiple browser windows and devices.
* **Rich Text Editing:** Format notes, create lists, and drop clickable hyperlinks using the built-in React Quill editor.
* **Code Editor Mode:** Switch to a syntax-highlighted CodeMirror 6 editor supporting JavaScript, TypeScript, Python, Java, C++, C, HTML, CSS, JSON, SQL, Go, Rust, Markdown, and Plain Text with line numbers, `Tab` indentation, one-click copy, and snippet download.
* **Optional Room Encryption:** Protect sensitive rooms with client-side AES passcode encryption (`crypto-js`) before data leaves the browser.
* **Light & Dark Themes:** Toggle between light and dark mode from the top navigation bar (saved in `localStorage`).
* **File Attachments:** Upload images or documents (up to 5MB) directly into Rich Text mode. Secure download links are automatically generated and synced.
* **Smart Auto-Save & Throttling:** Built-in debouncing (`800ms`), manual save flush, and client-side rate limits keep database usage light.
* **Frictionless Rooms:** Generate a random 6-character room code instantly, copy the room ID or shareable link, or join an existing room via a modal.

![SyncSpace UI](./public/syncspace_ui.png)
![SyncSpace UI](./public/syncspace_ide.png)

---

## Tech Stack

* **Frontend:** React 19 (built with Vite)
* **Routing:** React Router DOM
* **Editors:** React Quill (`react-quill-new`) & CodeMirror 6 (`@uiw/react-codemirror` with on-demand language loading)
* **Encryption:** `crypto-js` (optional client-side AES)
* **Styling:** Tailwind CSS v4
* **Backend / Database:** Supabase (PostgreSQL + RLS)
* **Realtime:** Supabase Realtime Channels (`postgres_changes` + Presence)
* **File Storage:** Supabase Storage Buckets (`room-files`)
* **Deployment:** Vercel

---

## Getting Started (Run Locally)

### Prerequisites
* [Node.js](https://nodejs.org/) (v18+ recommended)
* A free [Supabase](https://supabase.com/) account

### 1. Clone the repository
```bash
git clone https://github.com/16niraj/syncspace.git
cd syncspace
```

### 2. Install dependencies
```bash
npm install
```

### 3. Set up Supabase

1. Create a new Supabase project.
2. Open the **SQL Editor** in your Supabase dashboard and run [`supabase/setup.sql`](./supabase/setup.sql).
   * This creates the `rooms` table with ID/content length constraints, enables Realtime, configures Row Level Security (RLS) policies, and creates the public `room-files` Storage bucket with a 5MB file size limit.
   * *Note:* Supabase SQL Editor may show a *"destructive operations"* warning because the script uses `DROP POLICY IF EXISTS` to safely replace policies without duplicating them, no tables or stored data are deleted.
3. **If upgrading an existing `rooms` table** created before `supabase/setup.sql`, run this once in the SQL Editor to add the content-length constraint:
   ```sql
   ALTER TABLE public.rooms
     ADD CONSTRAINT rooms_content_max_len
     CHECK (content IS NULL OR char_length(content) <= 1100000);
   ```
4. *(Optional)* Enable `pg_cron` under **Database → Extensions** and run the commented `cron.schedule(...)` snippet in [`supabase/setup.sql`](./supabase/setup.sql) to delete expired rooms automatically every hour.

### 4. Configure environment variables
Create a `.env.local` file in the project root (ignored by Git) with your Supabase credentials:
```bash
VITE_SUPABASE_URL=https://your-project-id.supabase.co
VITE_SUPABASE_ANON_KEY=your-supabase-anon-key
```

### 5. Run and verify locally
```bash
# Start development server (http://localhost:5173)
npm run dev

# Run ESLint checks
npm run lint

# Build for production
npm run build
```

---