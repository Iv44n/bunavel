import { Body, Container, Head, Heading, Html, Link, Preview, Text } from 'react-email';

export interface WelcomeProps {
  name: string;
  appUrl: string;
  unsubscribeUrl: string;
}

export function Welcome({ name, appUrl, unsubscribeUrl }: WelcomeProps) {
  return (
    <Html lang="en">
      <Head />
      <Preview>Welcome to Acme, {name}</Preview>
      <Body style={{ fontFamily: 'sans-serif' }}>
        <Container>
          <Heading>Welcome, {name}!</Heading>
          <Text>
            Thanks for joining Acme. When new people join, we send you a short digest the next
            morning.
          </Text>
          <Link href={appUrl}>Open Acme</Link>
          <Text data-skip-in-text style={{ color: '#666', fontSize: 12 }}>
            Don&apos;t want the digest? <Link href={unsubscribeUrl}>Unsubscribe</Link>.
          </Text>
        </Container>
      </Body>
    </Html>
  );
}

Welcome.PreviewProps = {
  name: 'Ada',
  appUrl: 'http://localhost:3000',
  unsubscribeUrl: 'http://localhost:3000/unsubscribe?token=preview',
} satisfies WelcomeProps;

export default Welcome;
