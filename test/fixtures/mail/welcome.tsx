// A React Email template, as an app would write it (emails/welcome.tsx).
import { Body, Button, Container, Head, Heading, Html, Preview, Section, Text } from 'react-email';

export interface WelcomeProps {
  name: string;
  url: string;
  /** Optional, to check that template() keeps optional props optional. */
  plan?: 'free' | 'pro';
}

export function Welcome({ name, url, plan = 'free' }: WelcomeProps) {
  return (
    <Html lang="en">
      <Head />
      <Preview>Welcome aboard, {name}</Preview>
      <Body style={{ fontFamily: 'sans-serif' }}>
        <Container>
          <Heading>Welcome, {name}!</Heading>
          <Text>You are on the {plan} plan.</Text>
          <Button href={url} style={{ background: '#000', color: '#fff', padding: '12px 20px' }}>
            Get started
          </Button>
          <Section data-skip-in-text="true">
            <Text>Only in the HTML part.</Text>
          </Section>
        </Container>
      </Body>
    </Html>
  );
}

Welcome.PreviewProps = { name: 'Ada', url: 'https://example.com/start' } satisfies WelcomeProps;

export default Welcome;

/** The JSX form, as an app writes it in a .tsx file: `react: <Welcome name="Ada" url="..." />`. */
export const welcomeElement = (props: WelcomeProps) => <Welcome {...props} />;
