import "./globals.css";
export const metadata = { title: "Tenor · Your copilot for OTC trades", description: "Tenor turns a PM's trade idea into a booked, monitored OTC trade with human approval at every gate." };
export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
